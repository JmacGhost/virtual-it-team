// Chat and webhook gateway: lets users raise and reply to tickets from outside the service desk,
// and sends the team's replies back to them.
//
//  IN  - POST /webhook/inbound  any tool (Teams Workflows, Slack Workflow Builder, Zapier, Make, a form)
//        sends {"from": "user@company.com", "text": "...", "ticket_id"?: "HD-1004", "source"?: "teams"}
//        with header  x-vit-secret: <WEBHOOK_SECRET>.  New conversation -> new ticket; otherwise a reply.
//      - Slack two-way chat (optional): DMs to your Slack app arrive over Socket Mode, so no public URL needed.
//      - Ask IT channels: a Slack channel (ASK_IT_SLACK_CHANNELS) or a Teams channel (a Teams Workflow posts each
//        new channel message here). Every new post is its own ticket; replies in its thread are the conversation.
//        Posts from IT staff (ASK_IT_STAFF) never open tickets; their thread replies become internal notes.
//        Teams thread replies are read with Microsoft Graph (the M365 app, ChannelMessage.Read.All).
//      - The test chat page at http://127.0.0.1:4318 (simulation).
//  OUT - every public reply from the team goes back where the user wrote from (Slack DM/thread, the test page)
//        and to each URL in OUTGOING_WEBHOOKS (Slack incoming webhook, Teams Workflows, or any tool as JSON).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { undeliveredAgentReplies } from '../mcp/servicedesk/conversation.mjs';
import { decide } from '../mcp/integrations/access.mjs';
import { createAlerts } from '../mcp/security/alerts.mjs';
import { createDemo, demoFor } from './demo.mjs';
import { decideChange, pendingChanges } from '../mcp/servicedesk/change-decision.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const now = () => new Date().toISOString();
const firstName = (email) => (email.split('@')[0].split(/[._-]/)[0] || '').replace(/^./, (c) => c.toUpperCase());

export function createGateway({ env = {}, sd, dataDir, fetchImpl = fetch, log = () => {}, office = () => {}, onMessage = () => {}, onAsk = null, tasks = null }) {
  const transcriptFile = path.join(dataDir, 'chat', 'messages.json');
  const readT = () => (fs.existsSync(transcriptFile) ? JSON.parse(fs.readFileSync(transcriptFile, 'utf8')) : []);
  const record = (m) => { const all = readT(); all.push({ at: now(), ...m }); fs.mkdirSync(path.dirname(transcriptFile), { recursive: true }); fs.writeFileSync(transcriptFile, JSON.stringify(all.slice(-2000), null, 2)); };
  const outgoing = (env.OUTGOING_WEBHOOKS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const slack = env.SLACK_BOT_TOKEN ? createSlack({ env, fetchImpl, log }) : null;
  const alerts = createAlerts({ env, dataDir, sd, fetchImpl, log });
  const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
  const askItSlack = new Set(list(env.ASK_IT_SLACK_CHANNELS));
  const staff = new Set(list(env.ASK_IT_STAFF).map((e) => e.toLowerCase()));
  const isStaff = (email) => staff.has(String(email || '').toLowerCase());
  const teamsReplyHook = env.TEAMS_REPLY_WEBHOOK || '';
  const sentToTeams = new Set(); // our own posts, so a reply flow that posts as a person isn't read back as the user
  const OPEN = ['new', 'triaged', 'in_progress', 'waiting_on_user', 'escalated'];
  const plain = (x) => String(x || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
  // the ticket a chat thread belongs to (Slack thread ts or Teams root message id), whoever writes in it
  async function ticketForThread(thread) {
    if (!thread) return null;
    const hit = (await sd.search({ limit: 200 })).find((t) => !t.parent && t.meta?.chat?.thread === String(thread));
    return hit ? sd.getTicket(hit.id) : null;
  }
  async function staffNote(t, from, text, source) {
    await sd.addComment(t.id, { body: `${source} thread note from ${from}: ${text}`, visibility: 'internal', author: `it:${from}` });
    record({ ticket: t.id, user: from, from: 'it-staff', text, source });
    onMessage(t.id);
  }

  // Testing as someone from HR by first name ("Maya") or full name instead of an email address.
  const people = () => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'hr', 'people.json'), 'utf8')).filter((p) => p.work_email && !['left'].includes(p.status)); } catch { return []; } };
  // Senior IT: the people who approve changes and give the team work. On the test chat you can test as them
  // by typing "Senior IT"; set SENIOR_IT_EMAIL (comma-separated for several) to your real senior IT people.
  const seniorList = () => {
    const set = list(env.SENIOR_IT_EMAIL).map((e) => e.toLowerCase());
    if (set.length) return set;
    const domain = (people()[0]?.work_email || 'it@contoso.com').split('@')[1];
    return [`senior.it@${domain}`];
  };
  const isSenior = (email) => seniorList().includes(String(email || '').toLowerCase());
  function resolveUser(who) {
    const w = String(who || '').trim().toLowerCase();
    if (/^senior[\s-]*it$/.test(w)) return seniorList()[0];
    if (!w || w.includes('@')) return w;
    const all = people();
    let hits = all.filter((p) => String(p.name || '').toLowerCase() === w);
    if (!hits.length) hits = all.filter((p) => String(p.first_name || '').toLowerCase() === w);
    if (hits.length === 1) return hits[0].work_email.toLowerCase();
    if (hits.length > 1) throw new Error(`More than one ${who} in HR: ${hits.map((p) => p.name).join(', ')}. Use the full name.`);
    throw new Error(`Nobody called "${who}" in HR. Use a first name from the list, or an email address.`);
  }

  // ---------- outgoing ----------
  function webhookBody(url, event) {
    const { kind, ticket: t, text } = event;
    const line = `${t.id} ${kind === 'created' ? 'opened' : kind === 'reply' ? 'reply to' : kind === 'approval' ? 'approval asked of' : 'update for'} ${t.requester}: ${text}`;
    const host = new URL(url).host;
    if (host === 'hooks.slack.com') return { text: line };
    if (/logic\.azure\.com|powerplatform|powerautomate/.test(host))
      return { to: t.requester, ticket_id: t.id, summary: t.summary, status: t.status, kind, text, url: t.url || null };
    return { event: `ticket.${kind}`, ticket: { id: t.id, summary: t.summary, status: t.status, priority: t.priority, requester: t.requester, url: t.url || null }, text, at: now() };
  }
  async function sendOutgoing(event) {
    for (const url of outgoing) {
      try {
        const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(webhookBody(url, event)) });
        if (!res.ok) log(`webhook ${new URL(url).host} answered ${res.status}`);
      } catch (e) { log(`webhook ${url.slice(0, 40)} failed: ${e.message}`); }
    }
  }
  async function tellUser(t, text, kind) {
    const chat = t.meta?.chat || {};
    if (chat.provider === 'direct' && slack) await slack.dm(t.requester, text).catch((e) => log(`Slack DM failed: ${e.message}`)); // a ticket the team opened for them
    if (chat.provider === 'slack' && slack) await slack.post(chat.channel, text, chat.thread).catch((e) => log(`Slack post failed: ${e.message}`));
    if (chat.provider === 'teams' && teamsReplyHook && chat.thread) {
      // a Teams Workflow ("When an HTTP request is received" -> "Reply with a message in a channel") posts it in the thread
      sentToTeams.add(`${t.id}|${plain(text)}`);
      await fetchImpl(teamsReplyHook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ team: chat.team, channel: chat.channel, thread: chat.thread, ticket_id: t.id, text }) })
        .then((r) => { if (!r.ok) log(`Teams reply flow answered ${r.status}`); }).catch((e) => log(`Teams reply failed: ${e.message}`));
    }
    record({ ticket: t.id, user: t.requester, from: 'it', text });
    await sendOutgoing({ kind, ticket: t, text });
  }

  // ---------- incoming ----------
  async function openTicketFor(email, ticketId, thread) {
    if (ticketId) { try { return await sd.getTicket(ticketId); } catch { return null; } }
    const mine = await sd.search({ requester: email, limit: 20 });
    const recent = (t) => Date.now() - Date.parse(t.updated_at) < 24 * 3600e3;
    // only conversations that started in chat or a webhook; anything else gets its own ticket
    const pick = mine.find((t) => !t.parent && t.meta?.chat && (thread ? t.meta.chat.thread === thread : true) &&
      (['new', 'triaged', 'in_progress', 'waiting_on_user', 'escalated'].includes(t.status) || (t.status === 'resolved' && recent(t))));
    return pick ? sd.getTicket(pick.id) : null;
  }

  // "HD-1271 it worked" (or "hd1271"): the person says which of their own tickets they mean. Only when they name exactly one.
  async function namedTicket(email, text) {
    const said = new Set([...text.matchAll(/\b([a-z][a-z0-9_]{1,19}-|[a-z]{2,20}\s?)(\d{1,7})\b/gi)].map((m) => `${m[1].replace(/[-\s]$/, '')}-${m[2]}`.toUpperCase()));
    if (!said.size) return null;
    const mine = (await sd.search({ requester: email, limit: 1000 })).filter((t) => said.has(t.id) && !t.parent && !['demo', 'change', 'project'].includes(t.type));
    return mine.length === 1 ? mine[0].id : null;
  }

  // One message from a user, from any source. Returns { ticket, created }.
  async function handleInbound({ from, text, ticket_id, source = 'webhook', thread, channel, team, ts, force_new = false }) {
    from = resolveUser(from);
    text = /<\/?[a-z][^>]*>/i.test(String(text || '')) ? plain(text) : String(text || '').trim();
    if (thread != null) thread = String(thread);
    if (!force_new && !ticket_id && thread) { const byThread = await ticketForThread(thread); if (byThread) ticket_id = byThread.id; }
    if (!/^[^@\s]+@[^@\s]+$/.test(from)) throw new Error('"from" must be the user\'s email address');
    if (!text) throw new Error('"text" is empty');
    // senior IT on the test chat: "approve HD-1113" / "reject HD-1113 because ..." decides a change request
    const decision = source === 'chat-page' && isSenior(from) && text.match(/^(approve|reject)\s+([A-Z]+-\d+)\b[\s:,-]*(.*)$/is);
    if (decision) {
      const [, verb, id, why] = decision;
      const reject = verb.toLowerCase() === 'reject' ? (why.replace(/^because\s+/i, '').trim() || 'Rejected by senior IT') : null;
      record({ ticket: null, user: from, from: 'user', text, source });
      let reply;
      try {
        const c = await decideChange(sd, id.toUpperCase(), { by: `Senior IT (${from})`, reject });
        office({ type: 'ticket', action: reject ? 'change rejected' : 'change approved', ticket: c });
        reply = reject ? `${c.id} rejected. The agent who raised it will tell the requester and suggest another way.` : `${c.id} approved. The agent who raised it has been woken to carry on with exactly what it described.`;
      } catch (e) { reply = e.message; }
      record({ ticket: null, user: from, from: 'it', text: reply });
      return { ticket: { id: id.toUpperCase() }, created: false };
    }
    const forceNew = force_new || /^new[:\s]/i.test(text);
    if (forceNew) text = text.replace(/^new[:\s]+/i, '');
    // senior IT starting with another ticket's number ("HD-1055 remote session allowed"): a note from senior IT on
    // that ticket, which wakes its owner, instead of a new task for the Helpdesk Lead
    const named = !forceNew && isSenior(from) && text.match(/^\s*([A-Z][A-Z0-9]*-\d+)\b[\s:,.-]*/i);
    if (named) {
      let target = null;
      try { target = await sd.getTicket(named[1].toUpperCase()); } catch {}
      if (target && target.requester !== from && !target.parent && !['demo', 'change'].includes(target.type)) {
        const body = text.slice(named[0].length).trim() || text;
        await sd.addComment(target.id, { body, visibility: 'internal', author: `senior-it:${from}` });
        record({ ticket: target.id, user: from, from: 'user', text, source });
        office({ type: 'comment', ticketId: target.id, comment: { author: from, visibility: 'internal', body } });
        onMessage(target.id);
        const reply = `Added your note to ${target.id} and let its owner know.`;
        record({ ticket: target.id, user: from, from: 'it', text: reply });
        return { ticket: { id: target.id }, created: false };
      }
    }
    if (!forceNew && !ticket_id && !thread) ticket_id = await namedTicket(from, text);
    // an approver answering an access request
    let existing = null;
    if (!forceNew && !ticket_id) {
      const waiting = (await sd.search({ limit: 100 })).filter((t) => t.meta?.approval?.status === 'pending' && t.meta.approval.approver === from);
      const testing = /\btest(ed|s)?\b.*\b(pass(ed|es)?|fail(ed|s)?)\b/i.test(text) && (await sd.search({ requester: from, limit: 50 })).find((t) => t.meta?.app_test && t.status === 'waiting_on_user');
      const own = testing ? await sd.getTicket(testing.id) : await openTicketFor(from, null, thread);
      if (waiting.length && !testing && (decide(text) || !own)) existing = await sd.getTicket(waiting[0].id);
      else existing = own;
    } else if (!forceNew) existing = await openTicketFor(from, ticket_id, thread);
    const isApprover = existing?.meta?.approval?.approver === from && existing.requester !== from;
    const chat = { provider: source, channel: channel || null, ...(team ? { team } : {}), thread: thread || ts || null, delivered_at: now() };
    if (existing) {
      if (!existing.meta?.chat && !isApprover) await sd.updateTicket(existing.id, { meta: { chat } }); // replies now go back to this chat
      record({ ticket: existing.id, user: from, from: 'user', text, source });
      await sd.addComment(existing.id, { body: text, visibility: 'public', author: `user:${from}` });
      if (existing.status === 'closed') await sd.updateTicket(existing.id, { status: 'in_progress' }); // a reply reopens it
      office({ type: 'comment', ticketId: existing.id, comment: { author: from, visibility: 'public', body: text } });
      onMessage(existing.id);
      return { ticket: existing, created: false };
    }
    // a task from senior IT for the team (goes to the Helpdesk Lead to split up, not to triage)
    const seniorTask = isSenior(from);
    const summary = (seniorTask ? '[Senior IT task] ' : '') + (text.split(/[.!?\n]/)[0].slice(0, 90) || 'Help request');
    const channelName = ['teams', 'slack', 'email', 'portal'].includes(source) ? source : 'portal';
    const t = await sd.createTicket({ summary, description: text, requester: from, channel: channelName, meta: { chat, ...(seniorTask ? { senior_it_task: true } : {}) } });
    if (seniorTask) await sd.updateTicket(t.id, { assignee: 'help-desk-lead', meta: { senior_it_task: true } });
    record({ ticket: t.id, user: from, from: 'user', text, source });
    if (!t.meta?.chat) await sd.updateTicket(t.id, { meta: { chat } });
    office({ type: 'ticket', action: 'created', ticket: t });
    await tellUser({ ...t, meta: { chat } }, seniorTask
      ? `Got it. I've logged your task as ${t.id}. The Helpdesk Lead will split it across the team and report back here. Reply to add anything.`
      : `Hi ${firstName(from)}, thanks. I've logged this as ${t.id} and the IT team is on it. Reply here to add anything.`, 'created');
    onMessage(t.id);
    return { ticket: t, created: true };
  }

  // A message in an Ask IT channel. New top-level post -> its own ticket (the post is the thread).
  // Reply in a ticket's thread -> the conversation. IT staff: never a new ticket; thread replies are internal notes.
  async function channelPost({ from, text, source, channel, team, thread, ts }) {
    from = resolveUser(from);
    if (thread && String(thread) !== String(ts)) {
      const t = await ticketForThread(thread);
      if (!t) return null; // a thread that isn't a ticket (chit-chat)
      if (isStaff(from)) { await staffNote(t, from, plain(text), source); return { ticket: t, created: false }; }
      return handleInbound({ from, text, ticket_id: t.id, source, channel, team, thread });
    }
    if (isStaff(from)) return null;
    return handleInbound({ from, text, source, channel, team, thread: ts, force_new: true });
  }

  // Teams can't send thread replies to a workflow, so they're read with Microsoft Graph (application permission
  // ChannelMessage.Read.All on the Microsoft 365 app, plus User.Read.All to see who wrote).
  let graphToken = null;
  async function graph(p) {
    if (!graphToken || graphToken.exp < Date.now() + 60e3) {
      const r = await fetchImpl(`https://login.microsoftonline.com/${env.AZURE_TENANT_ID}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: env.AZURE_CLIENT_ID, client_secret: env.AZURE_CLIENT_SECRET, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }) });
      const j = await r.json();
      if (!j.access_token) throw new Error(`Graph sign-in failed: ${j.error_description || j.error || r.status}`);
      graphToken = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
    }
    const r = await fetchImpl(`https://graph.microsoft.com/v1.0${p}`, { headers: { authorization: `Bearer ${graphToken.value}` } });
    if (!r.ok) throw new Error(`Graph ${r.status} on ${p.split('?')[0]}`);
    return r.json();
  }
  const teamsGraphOn = () => !!(env.AZURE_TENANT_ID && env.AZURE_CLIENT_ID && env.AZURE_CLIENT_SECRET) && env.TEAMS_READ_REPLIES !== 'off';
  const upn = {};
  async function pollTeamsReplies() {
    if (!teamsGraphOn()) return 0;
    let n = 0;
    for (const s of await sd.search({ limit: 200 })) {
      const c = s.meta?.chat;
      if (c?.provider !== 'teams' || !c.team || !c.channel || !c.thread || !OPEN.concat('resolved').includes(s.status)) continue;
      const seen = c.teams_seen || s.created_at || '';
      const { value = [] } = await graph(`/teams/${encodeURIComponent(c.team)}/channels/${encodeURIComponent(c.channel)}/messages/${encodeURIComponent(c.thread)}/replies?$top=50`);
      const fresh = value.filter((m) => m.createdDateTime > seen && m.from?.user?.id && !m.from.application && m.messageType === 'message').sort((a, b) => a.createdDateTime.localeCompare(b.createdDateTime));
      if (!fresh.length) continue;
      for (const m of fresh) {
        const uid = m.from.user.id;
        const from = (upn[uid] ||= await graph(`/users/${uid}?$select=mail,userPrincipalName`).then((u) => (u.mail || u.userPrincipalName || '').toLowerCase()));
        const text = plain(m.body?.content);
        if (!from || !text || sentToTeams.has(`${s.id}|${text}`)) continue;
        await channelPost({ from, text, source: 'teams', channel: c.channel, team: c.team, thread: c.thread, ts: m.id });
        n++;
      }
      const t = await sd.getTicket(s.id);
      await sd.updateTicket(s.id, { meta: { chat: { ...t.meta.chat, teams_seen: fresh.at(-1).createdDateTime } } });
    }
    return n;
  }

  // Asks the approver of a new access request (chat page, Slack DM, webhooks).
  async function askApprover(t) {
    const ap = t.meta.approval;
    const text = `Hi ${firstName(ap.approver)}, ${ap.requester} has asked for access to ${ap.access} (ticket ${t.id}). Reply "approve" or "reject".`;
    if (slack) await slack.dm(ap.approver, text).catch((e) => log(`Slack DM to approver failed: ${e.message}`));
    record({ ticket: t.id, user: ap.approver, from: 'it', text });
    await sendOutgoing({ kind: 'approval', ticket: { ...t, requester: ap.approver }, text });
    await sd.updateTicket(t.id, { meta: { approval: { ...ap, notified_at: now() } } });
  }

  // Sends the team's new public replies to users who wrote in from chat or a webhook.
  async function deliverReplies() {
    let sent = 0;
    for (const s of await sd.search({ limit: 100 })) {
      if (s.meta?.approval?.status === 'pending' && !s.meta.approval.notified_at) { await askApprover(await sd.getTicket(s.id)); sent++; }
      if (!s.meta?.chat || s.comment_count === 0) continue;
      const t = await sd.getTicket(s.id);
      const replies = undeliveredAgentReplies(t, t.meta.chat.delivered_at);
      if (!replies.length) continue;
      for (const c of replies) { await tellUser(t, c.body, t.status === 'resolved' ? 'resolved' : 'reply'); sent++; }
      await sd.updateTicket(t.id, { meta: { chat: { ...t.meta.chat, delivered_at: replies.at(-1).at } } });
    }
    return sent;
  }

  // ---------- questions for the IT team (no ticket) ----------
  // "Are all C-level requests P1?" A question is answered read-only by the team (onAsk, the listener runs the
  // Helpdesk Lead with reading tools only). Nothing is logged as a ticket; questions live in data/chat/questions.json.
  const qFile = path.join(dataDir, 'chat', 'questions.json');
  const readQ = () => (fs.existsSync(qFile) ? JSON.parse(fs.readFileSync(qFile, 'utf8')) : []);
  const writeQ = (all) => { fs.mkdirSync(path.dirname(qFile), { recursive: true }); fs.writeFileSync(qFile, JSON.stringify(all.slice(-500), null, 2)); };
  const updateQ = (id, patch) => writeQ(readQ().map((q) => (q.id === id ? { ...q, ...patch } : q)));
  async function askQuestion({ from, question }) {
    from = resolveUser(from);
    question = String(question || '').trim();
    if (!/^[^@\s]+@[^@\s]+$/.test(from)) throw new Error('Say who you are (a first name from HR, "Senior IT" or an email address)');
    if (!question) throw new Error('The question is empty');
    if (question.length > 2000) throw new Error('Keep the question under 2000 characters');
    const q = { id: `Q-${Date.now().toString(36)}`, at: now(), user: from, question, status: 'thinking' };
    writeQ([...readQ(), q]);
    if (!onAsk) { updateQ(q.id, { status: 'failed', answer: 'Questions need the ticket listener running (npm run listen).' }); return { ...q, status: 'failed' }; }
    Promise.resolve().then(() => onAsk(q))
      .then((r) => updateQ(q.id, { status: 'answered', answer: String(r?.answer || '').slice(0, 8000), by: r?.by || null, answered_at: now() }))
      .catch((e) => updateQ(q.id, { status: 'failed', answer: e.message, answered_at: now() }));
    return q;
  }
  const questionsFor = (user) => readQ().filter((q) => q.user === user).slice(-20);

  // ---------- the workflow behind a ticket, for the test chat's demo panel ----------
  // The user's latest chat ticket (or the one asked for), with where it is in its life, who owns it,
  // and everything hanging off it: subtasks, handoffs to other agents, change requests and approvals.
  async function workflowFor(user, ticketId) {
    let id = ticketId;
    if (!id) {
      const mine = readT().filter((m) => m.user === user && m.ticket);
      id = mine.at(-1)?.ticket;
    }
    const senior = isSenior(user);
    const waiting = senior ? (await pendingChanges(sd)).map((c) => ({ id: c.id, summary: c.summary.replace(/^Change request:\s*/i, ''), raised_by: c.meta?.change?.requested_by || null, risk: c.meta?.change?.risk || null, from: c.meta?.change?.related_ticket || null })) : undefined;
    if (!id) return { ticket: null, senior, waiting };
    const t = await sd.getTicket(id);
    const all = await sd.search({ limit: 1000 });
    const kids = all.filter((c) => c.parent === t.id).sort((a, b) => (a.step ?? 0) - (b.step ?? 0) || a.created_at.localeCompare(b.created_at));
    // projects an agent opened for this ticket (their description says "From HD-xxxx"), and change requests
    // raised for the ticket or for one of those projects
    const projects = all.filter((c) => !c.parent && c.type === 'project' && new RegExp(`\\bFrom ${t.id}\\b`).test(c.description || ''));
    const linked = new Set([t.id, ...projects.map((p) => p.id)]);
    const changes = all.filter((c) => linked.has(c.meta?.change?.related_ticket) && c.parent !== t.id);
    const done = (s) => ['resolved', 'closed'].includes(s);
    const steps = [...kids, ...projects, ...changes].map((c) => {
      const sub = c.type === 'project' ? all.filter((k) => k.parent === c.id) : [];
      return {
        id: c.id,
        kind: c.meta?.handoff ? 'handoff' : (c.type === 'change' || c.meta?.itil === 'change') ? 'change' : c.type === 'project' ? 'project' : 'subtask',
        summary: c.summary.replace(/^COMPLETE - /, '') + (sub.length ? ` (${sub.filter((k) => done(k.status)).length}/${sub.length} steps done)` : ''),
        assignee: c.assignee || null,
        status: c.status,
        approval: c.meta?.approval?.status || (c.approval_needed && !done(c.status) ? 'pending' : null),
      };
    });
    const demo = t.type === 'demo' ? t.meta?.demo : null; // its steps are on the ticket itself
    if (demo) steps.push(...(demo.steps || []).map((s, i) => ({ id: `${t.id}-${i + 1}`, ...s })));
    const approval = t.meta?.approval || demo?.approval || null;
    const anyChange = steps.some((s) => s.kind === 'change');
    const changesApproved = steps.filter((s) => s.kind === 'change').every((s) => !['pending', 'asked'].includes(s.approval));
    const order = ['new', 'triaged', 'in_progress', 'resolved', 'closed'];
    const at = t.status === 'escalated' || t.status === 'waiting_on_user' ? 2 : Math.max(0, order.indexOf(t.status));
    const triaged = at >= 1; // a new ticket is still with help-desk-triage
    const stages = [
      { key: 'logged', label: 'Logged', state: 'done' },
      { key: 'triaged', label: 'Triaged', state: triaged ? 'done' : 'now' },
    ];
    if (approval || anyChange) {
      const ok = (approval ? approval.status === 'approved' : true) && changesApproved;
      const no = approval?.status === 'rejected' || steps.some((s) => s.approval === 'rejected');
      stages.push({ key: 'approval', label: demo && approval ? 'Owner approval' : approval ? 'Manager approval' : 'Senior IT approval', state: no ? 'blocked' : ok ? 'done' : triaged ? 'now' : 'todo' });
    }
    const working = steps.length ? `Work (${steps.filter((s) => done(s.status)).length}/${steps.length})` : 'Work';
    const prev = stages.at(-1).state;
    stages.push({ key: 'work', label: working, state: at >= 3 ? 'done' : prev === 'done' && triaged ? 'now' : 'todo' });
    stages.push({ key: 'resolved', label: 'Resolved', state: at >= 3 ? 'done' : 'todo' });
    stages.push({ key: 'closed', label: 'Closed', state: at >= 4 ? 'done' : 'todo' });
    const activity = (t.comments || []).slice(-8).map((c) => ({ at: c.at, author: c.author, visibility: c.visibility, body: String(c.body || '').slice(0, 280) }));
    return {
      ticket: { id: t.id, summary: t.summary, status: t.status, priority: t.priority, type: t.type, itil: t.meta?.itil || null, assignee: t.assignee || null, approval },
      stages, steps, activity, senior, waiting,
    };
  }

  const demo = createDemo({ env, dataDir, sd, record, office, log, stepMs: Number(env.VIT_DEMO_STEP_MS || 3000) });

  // ---------- HTTP: incoming webhook + test chat page ----------
  // "local" = this machine itself (the office page, a script here). Anything that came through a reverse proxy
  // (Caddy, a load balancer) carries X-Forwarded-For and is treated as coming from outside, even though the
  // proxy connects from 127.0.0.1 when it runs on the same server.
  const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for'] && !req.headers.forwarded;
  function listen(port = Number(env.CHAT_PORT || 4318), host = env.CHAT_HOST || '127.0.0.1') {
    const page = fs.readFileSync(path.join(here, 'chat.html'), 'utf8');
    const srv = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://x');
      const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      try {
        if (req.method === 'GET' && url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(page); }
        if (req.method === 'GET' && url.pathname === '/api/messages') {
          const user = resolveUser(url.searchParams.get('user') || '');
          const mine = readT().filter((m) => m.user === user);
          // closed tickets drop out of the chat (the full history stays on the ticket and in data/chat/messages.json)
          const closed = new Set();
          for (const id of new Set(mine.map((m) => m.ticket).filter(Boolean))) {
            try { const t = await sd.getTicket(id); if (t.status === 'closed' && !(t.type === 'demo' && Date.now() - Date.parse(t.updated_at) < 10 * 60e3)) closed.add(id); } catch {} // a finished demo stays a while, so you can read how it ended
          }
          return send(200, mine.filter((m) => !closed.has(m.ticket)).slice(-100));
        }
        // security alerts from Datadog, Splunk, CrowdStrike, Jamf Protect, Defender... -> a ticket each + Slack/Teams
        if (req.method === 'POST' && /^\/webhook\/security(\/[\w-]+)?$/.test(url.pathname)) {
          const local = isLocal(req);
          const secret = env.SECURITY_WEBHOOK_SECRET || env.WEBHOOK_SECRET;
          const given = req.headers['x-vit-secret'] || url.searchParams.get('key'); // Splunk can't set headers, so ?key= works too
          if (!local && (!secret || given !== secret)) return send(401, { error: 'missing or wrong x-vit-secret (or ?key=)' });
          let body = '';
          for await (const chunk of req) { body += chunk; if (body.length > 512e3) return send(413, { error: 'too big' }); }
          const hint = url.pathname.split('/')[3] || '';
          const items = (() => { const j = JSON.parse(body || '{}'); return Array.isArray(j) ? j : [j]; })();
          const out = [];
          for (const item of items.slice(0, 50)) {
            const r = await alerts.ingest(item, hint);
            out.push({ alert: r.alert?.id || null, ticket: r.ticket || null, duplicate: !!r.duplicate, ignored: r.ignored || undefined });
            if (r.ticket && !r.duplicate) {
              office({ type: 'ticket', action: 'created', ticket: { id: r.ticket, summary: `[Security ${r.alert.severity}] ${r.alert.title}`, requester: 'security-alerts', status: 'new', priority: r.alert.severity } });
              log(`security alert ${r.alert.id} (${r.alert.severity}, ${r.alert.source}) -> ${r.ticket}`);
            }
            if (r.ticket) onMessage(r.ticket);
          }
          return send(200, { received: out.length, results: out });
        }
        // a question for the IT team, answered without a ticket (local only: it runs Claude on this machine)
        if (url.pathname === '/api/ask') {
          if (!isLocal(req)) return send(403, { error: 'local only' });
          if (req.method === 'GET') return send(200, questionsFor(resolveUser(url.searchParams.get('user') || '')));
          if (req.method === 'POST') {
            let body = '';
            for await (const chunk of req) { body += chunk; if (body.length > 16e3) return send(413, { error: 'too big' }); }
            const j = JSON.parse(body || '{}');
            return send(200, await askQuestion({ from: j.from, question: j.question }));
          }
        }
        // "Push tasks": what is waiting for the AI, and trying it now
        if (url.pathname === '/api/tasks' && ['GET', 'POST'].includes(req.method)) {
          if (!isLocal(req)) return send(403, { error: 'local only' });
          if (!tasks) return send(404, { error: 'The ticket listener is not running' });
          return send(200, req.method === 'POST' ? tasks.push() : tasks.state());
        }
        // "Stop demos": are demos off, and switching them
        if (url.pathname === '/api/demos' && ['GET', 'POST'].includes(req.method)) {
          if (!isLocal(req)) return send(403, { error: 'local only' });
          if (req.method === 'GET') return send(200, demo.state());
          let body = '';
          for await (const chunk of req) { body += chunk; if (body.length > 1e3) return send(413, { error: 'too big' }); }
          const { off } = JSON.parse(body || '{}');
          if (typeof off !== 'boolean') return send(400, { error: 'off must be true or false' });
          log(off ? 'Demos stopped: live testing' : 'Demos are on again');
          return send(200, await demo.set(off));
        }
        // an example button: one ticket, played from start to finish (chat/demo.mjs)
        if (req.method === 'POST' && url.pathname === '/api/demo') {
          if (!isLocal(req)) return send(403, { error: 'local only' });
          let body = '';
          for await (const chunk of req) { body += chunk; if (body.length > 4e3) return send(413, { error: 'too big' }); }
          const j = JSON.parse(body || '{}'), from = resolveUser(j.from);
          if (!/^[^@\s]+@[^@\s]+$/.test(from)) return send(400, { error: 'Pick who you are testing as first' });
          return send(200, await demo.start({ kind: String(j.demo), from }));
        }
        // the workflow behind a chat ticket (test chat demo): stages, owner, subtasks, handoffs, change requests, activity
        if (req.method === 'GET' && url.pathname === '/api/workflow') {
          if (!isLocal(req)) return send(403, { error: 'local only' });
          return send(200, await workflowFor(resolveUser(url.searchParams.get('user') || ''), url.searchParams.get('ticket')));
        }
        if (req.method === 'GET' && url.pathname === '/api/people') {
          if (!isLocal(req)) return send(403, { error: 'local only' });
          return send(200, people().filter((p) => p.status !== 'hired').map((p) => ({ first_name: p.first_name, name: p.name, email: p.work_email, department: p.department, job_title: p.job_title, office: !!p.office_robot })));
        }
        if (req.method === 'POST' && (url.pathname === '/webhook/inbound' || url.pathname === '/api/send')) {
          const local = url.pathname === '/api/send';
          if (local && !isLocal(req)) return send(403, { error: 'local only' });
          if (!local && (!env.WEBHOOK_SECRET || req.headers['x-vit-secret'] !== env.WEBHOOK_SECRET)) return send(401, { error: 'missing or wrong x-vit-secret' });
          let body = '';
          for await (const chunk of req) { body += chunk; if (body.length > 64e3) return send(413, { error: 'too big' }); }
          const j = JSON.parse(body || '{}');
          if (j.ask_it) { // a post in a Teams (or other) Ask IT channel, from the Teams Workflow
            const r = await channelPost({ from: j.from, text: j.text, source: j.source || 'teams', channel: j.channel, team: j.team, thread: j.thread || null, ts: j.message_id || j.ts });
            return send(200, r ? { ticket_id: r.ticket.id, created: r.created } : { ignored: true });
          }
          const kind = local && demoFor(j.text);
          if (kind) return send(200, await demo.start({ kind, from: resolveUser(j.from) }));
          const r = await handleInbound({ ...j, source: local ? 'chat-page' : j.source || 'webhook' });
          return send(200, { ticket_id: r.ticket.id, created: r.created });
        }
        send(404, { error: 'not found' });
      } catch (e) { send(400, { error: e.message }); }
    });
    srv.listen(port, host, () => log(`Chat + webhooks on http://${host}:${port} (test chat page at /, incoming webhook at POST /webhook/inbound)`));
    return srv;
  }

  async function start() {
    await demo.tidy().catch((e) => log(`demos: ${e.message}`));
    const srv = listen();
    if (slack) await slack.connect((m) => slackMessage(m).catch((e) => log(`Slack message failed: ${e.message}`)));
    const timer = setInterval(() => deliverReplies().catch((e) => log(`reply delivery failed: ${e.message}`)), Number(env.CHAT_DELIVER_SEC || 2) * 1000);
    if (teamsGraphOn()) log('Teams: reading replies in Ask IT ticket threads with Microsoft Graph');
    const teamsTimer = setInterval(() => pollTeamsReplies().catch((e) => log(`Teams replies: ${e.message}`)), Number(env.TEAMS_POLL_SEC || 30) * 1000);
    return { stop: () => { clearInterval(timer); clearInterval(teamsTimer); srv.close(); slack?.close(); } };
  }

  // Slack: DMs to the app work as before; posts in an Ask IT channel go through channelPost; other channels are ignored.
  async function slackMessage(m) {
    if (m.channel_type === 'im' || (!m.channel_type && !askItSlack.size)) return handleInbound({ ...m, source: 'slack' });
    if (askItSlack.has(m.channel)) return channelPost({ ...m, source: 'slack' });
    return null;
  }

  return { handleInbound, channelPost, slackMessage, pollTeamsReplies, deliverReplies, workflowFor, askQuestion, questionsFor, listen, start, webhookBody };
}

// ---------- Slack two-way chat over Socket Mode (no public URL needed) ----------
// Needs a Slack app with Socket Mode on, an app-level token (connections:write) in SLACK_APP_TOKEN,
// a bot token in SLACK_BOT_TOKEN with chat:write, im:history, users:read, users:read.email,
// and the "message.im" bot event. Users DM the app; each DM thread is one ticket.
// Ask IT channel: also add channels:history (and groups:history for a private channel), the "message.channels"
// (and "message.groups") bot events, invite the app to the channel and put its id in ASK_IT_SLACK_CHANNELS.
export function createSlack({ env, fetchImpl = fetch, log = () => {} }) {
  let ws = null, closed = false;
  const api = async (method, body, token = env.SLACK_BOT_TOKEN) => {
    const res = await fetchImpl(`https://slack.com/api/${method}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(body || {}) });
    const j = await res.json();
    if (!j.ok) throw new Error(`Slack ${method}: ${j.error}`);
    return j;
  };
  const emails = {};
  // users.info ignores JSON bodies (it answers user_not_found), so ask with a query string.
  const emailOf = async (user) => (emails[user] ||= (await fetchImpl(`https://slack.com/api/users.info?user=${encodeURIComponent(user)}`, { headers: { authorization: `Bearer ${env.SLACK_BOT_TOKEN}` } }).then((r) => r.json())).user?.profile?.email);
  return {
    post: (channel, text, thread_ts) => api('chat.postMessage', { channel, text, ...(thread_ts ? { thread_ts } : {}) }),
    // DM someone by email (needs users:read.email and im:write)
    async dm(email, text) {
      const { user } = await fetchImpl(`https://slack.com/api/users.lookupByEmail?email=${encodeURIComponent(email)}`, { headers: { authorization: `Bearer ${env.SLACK_BOT_TOKEN}` } }).then((r) => r.json());
      if (!user) throw new Error(`no Slack user for ${email}`);
      const { channel } = await api('conversations.open', { users: user.id });
      return api('chat.postMessage', { channel: channel.id, text });
    },
    async connect(onMessage) {
      if (!env.SLACK_APP_TOKEN) { log('Slack: SLACK_APP_TOKEN missing, so only outgoing posts work'); return; }
      if (typeof WebSocket === 'undefined') { log('Slack two-way chat needs Node.js 22 or newer'); return; }
      const open = async () => {
        const { url } = await api('apps.connections.open', {}, env.SLACK_APP_TOKEN);
        ws = new WebSocket(url);
        ws.onmessage = async (ev) => {
          const msg = JSON.parse(ev.data);
          if (msg.envelope_id) ws.send(JSON.stringify({ envelope_id: msg.envelope_id }));
          const e = msg.payload?.event;
          if (msg.type !== 'events_api' || !e || e.type !== 'message' || e.bot_id || e.subtype) return;
          const from = await emailOf(e.user).catch(() => null);
          if (!from) return log(`Slack: no email for user ${e.user} (add users:read.email)`);
          onMessage({ from, text: e.text, channel: e.channel, channel_type: e.channel_type, thread: e.thread_ts || null, ts: e.ts });
        };
        ws.onclose = () => { if (!closed) setTimeout(() => open().catch((err) => log(`Slack reconnect failed: ${err.message}`)), 5000); };
        log('Slack: connected (Socket Mode)');
      };
      await open().catch((e) => log(`Slack connect failed: ${e.message}`));
    },
    close() { closed = true; ws?.close(); },
  };
}
