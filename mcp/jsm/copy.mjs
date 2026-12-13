// Keeps the team's service desk and Jira Service Management together. Two switches (Settings > Guard rails):
//
// VIT_JIRA_COPY=true: our tickets are copied to Jira, so people who work in Jira can follow them there.
//  - a new ticket becomes a Jira request (tickets from before the copy was switched on stay here); change requests
//    (e.g. from senior IT) are copied too, but approval is still only given here, never in Jira
//  - the conversation with the person is added as comments that say who wrote them; the agents' internal notes are never copied
//    (the request belongs to the account that made the token, so nobody else is sent them)
//  - the Jira status follows ours. Closed can be final in Jira: if our ticket is opened again, a follow-up request is made there
//
// VIT_JIRA_INTAKE=true: the team works on requests people raise in Jira.
//  - a new request becomes a ticket here and goes to triage (requests from before it was switched on are left alone)
//  - the team's replies go back to Jira as replies to the customer; what the person who raised it writes there comes back here
//  - only that person, by their Atlassian account, counts as the requester. What anyone else writes in Jira is added as an
//    internal note signed "jira", so nothing typed in Jira can count as somebody's approval
//  - a request we finish becomes Resolved there, not Closed, so a reply can open it again
//  - a request closed in Jira closes our ticket. At most VIT_JIRA_INTAKE_PER_HOUR (20) new ones an hour; the rest wait
//
// Uses the ATLASSIAN_* keys; the token needs the write scopes.
// What was copied is kept in data/jira-copy.json, so a restart never makes a second request.
import fs from 'node:fs';
import path from 'node:path';
import { isDemo, isWorkflow, isUserComment, pendingUserReply } from '../servicedesk/conversation.mjs';
import { createJsm } from './jsm.mjs';

export const COPY_TOOLS = ['getJsmRequestCreationOptions', 'createJsmRequest', 'searchJiraIssuesUsingJql', 'addOrEditJiraIssueComment', 'listJiraIssueTransitions', 'transitionJiraIssue', 'getJsmRequest', 'listJiraIssueComments', 'getJiraUser'];
// our status -> the Jira statuses that mean the same, best first (new and triaged: Jira's own starting status)
const STAGE = { in_progress: 'working', escalated: 'escalated', waiting_on_user: 'waiting', resolved: 'done', closed: 'closed' };
const FINISHED = ['done', 'closed'];
const JIRA = { working: ['in progress', 'work in progress'], escalated: ['escalated', 'in progress', 'work in progress'], waiting: ['waiting for customer', 'pending'], done: ['resolved', 'done', 'completed', 'closed'], closed: ['closed'] };
const REQUEST_TYPE = /^(get it help|general|it help|ask a question)/i;

const read = (r) => {
  const text = (r.content || []).map((c) => c.text || '').join('');
  if (r.isError) throw new Error(text.slice(0, 300));
  const j = JSON.parse(text), d = j.data ?? j;
  // Atlassian can answer "it worked" with a refusal inside, so look for one
  if (d?.error) throw new Error(`${d.message || d.error}${d.problems?.length ? ` (${d.problems.map((p) => p.reason).join('; ')})` : ''}`.slice(0, 300));
  return d;
};

export function createJiraCopy({ env, dataDir, sd, log = () => {}, nameOf = () => null, settleMs = 60000, connect = () => createJsm({ env, pass: COPY_TOOLS }) }) {
  const file = path.join(dataDir, 'jira-copy.json');
  const load = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw new Error(`data/jira-copy.json can't be read, so nothing is copied: ${e.message}`); } };
  const save = (s) => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(`${file}.tmp`, JSON.stringify(s, null, 2)); fs.renameSync(`${file}.tmp`, file); };
  const copyOn = () => env.VIT_JIRA_COPY === 'true', intakeOn = () => env.VIT_JIRA_INTAKE === 'true';
  const on = () => (copyOn() || intakeOn()) && sd.name !== 'jira';
  const project = () => { const p = String(env.VIT_JIRA_COPY_PROJECT || 'IT').trim().toUpperCase(); if (!/^[A-Z][A-Z0-9_]{0,19}$/.test(p)) throw new Error('VIT_JIRA_COPY_PROJECT should be a Jira project key, like IT'); return p; };
  let busy = false, lastError = '', link = null; // the connection is kept between checks
  const keys = () => [env.ATLASSIAN_SITE, env.ATLASSIAN_EMAIL, env.ATLASSIAN_API_TOKEN].join('\n');
  const hang = async () => { const l = link; link = null; await l?.jsm.close().catch(() => {}); };
  async function jira() { if (link && link.keys !== keys()) await hang(); link ||= { jsm: connect(), keys: keys() }; return link.jsm; }

  async function target(jsm, s) {
    const p = project();
    if (s.desk?.project === p) return s.desk;
    const o = read(await jsm.call('getJsmRequestCreationOptions', { projectKey: p }));
    const type = (o.requestTypes || []).find((t) => REQUEST_TYPE.test(t.name)) || (o.requestTypes || [])[0];
    if (!o.serviceDesk?.id || !type) throw new Error(`Jira project ${p} has no request types to use`);
    s.desk = { project: p, service_desk: String(o.serviceDesk.id), request_type: String(type.id), request_type_name: type.name };
    save(s);
    return s.desk;
  }
  // How a message reads in Jira. Everything is written with one Jira account, so each message says who it's really from.
  // Someone who wrote in from Jira gets the team's replies as they are.
  const person = (who) => { const e = String(who || '').replace(/^user:/, ''); try { return nameOf(e) || e; } catch { return e; } };
  const inJira = (m, t, c) => (isUserComment(m, t) ? `**${person(m.author)} (customer):**\n\n${m.body}` : c.origin === 'jira' ? m.body : `**IT Help Desk:**\n\n${m.body}`).slice(0, 30000);
  async function create(jsm, s, t, c) {
    const d = await target(jsm, s);
    // it stopped halfway last time: Jira may already have the request
    if (c.creating) {
      const found = (read(await jsm.call('searchJiraIssuesUsingJql', { jql: `project = "${d.project}" AND summary ~ "\\"${t.id}\\""`, maxResults: 10, fields: ['summary'] })).issues || []).find((i) => String(i.fields?.summary ?? i.summary ?? '').startsWith(`[${t.id}]`) && !c.before?.includes(i.key));
      if (found) { c.key = found.key; delete c.creating; save(s); return; }
    }
    c.creating = true; save(s);
    const raisedBy = (r) => { const e = String(r || 'unknown').replace(/^user:/, ''), n = person(e); return n === e ? e : `${n} (${e})`; };
    const r = read(await jsm.call('createJsmRequest', { serviceDeskId: d.service_desk, requestTypeId: d.request_type, requestFieldValues: {
      summary: `[${t.id}] ${t.summary}`.replace(/\s+/g, ' ').slice(0, 250), description: `${String(t.description || t.summary).slice(0, 20000)}\n\nCustomer: ${raisedBy(t.requester)}. Raised with the Virtual IT Team. This is a copy of ${t.id}: the team works on it there.${c.before?.length ? ` It was opened again after ${c.before.at(-1)} was closed, so see that one for what came before.` : ''}`,
    } }));
    if (!r.issueKey) throw new Error('Jira did not say which request it created');
    Object.assign(c, { key: r.issueKey, url: r.agentUrl || null, in: [] }); delete c.creating; save(s);
    log(`${t.id} copied to Jira as ${c.key}`);
    await sd.addComment(t.id, { body: `Copied to Jira Service Management as ${c.key}${c.url ? `: ${c.url}` : ''}`, visibility: 'internal', author: 'jira-copy' });
  }
  async function follow(jsm, s, t, c) {
    const full = await sd.getTicket(t.id);
    // opened again after Jira closed it. A "thank you" does that too, so first see whether it stays open.
    // (Resolved counts too: some Jira workflows end at Resolved or Done, with no way back)
    if (FINISHED.includes(c.stage) && c.origin !== 'jira' && !['resolved', 'closed'].includes(full.status)) {
      const quiet = Date.now() - Date.parse(full.updated_at);
      if (quiet < settleMs || (pendingUserReply(full) && quiet < 15 * settleMs)) return; // looked at again on the next check
      const ways = (read(await jsm.call('listJiraIssueTransitions', { issueIdOrKey: c.key })).transitions || []).filter((x) => x.isAvailable !== false);
      if (!ways.length) { // closed for good there: carry on in a new request
        const old = c.key;
        (c.before ||= []).push(old); delete c.key; delete c.stage; save(s);
        await create(jsm, s, t, c);
        try { read(await jsm.call('addOrEditJiraIssueComment', { issueIdOrKey: old, jsmCommentType: 'internalNote', commentBody: `${t.id} was opened again. It continues in ${c.key}.` })); } catch (e) { log(`${old}: could not add where it continues: ${e.message}`); }
      }
    }
    for (const m of (full.comments || []).filter((x) => x.visibility === 'public' && x.at > (c.copied_to || ''))) {
      if (c.from_jira?.includes(m.at)) { c.copied_to = m.at; save(s); continue; } // it came from there
      const sent = read(await jsm.call('addOrEditJiraIssueComment', { issueIdOrKey: c.key, jsmCommentType: 'publicComment', commentBody: inJira(m, full, c) }));
      if (sent.commentId) (c.in ||= []).push(String(sent.commentId)); // ours, so it isn't read back as somebody's comment
      c.copied_to = m.at; save(s);
    }
    // someone's own request stops at Resolved, so their reply can still open it again
    const stage = full.status === 'closed' && c.origin === 'jira' ? 'done' : STAGE[full.status];
    if (stage && stage !== c.stage && !(stage === 'waiting' && pendingUserReply(full))) { // they just wrote, so it isn't waiting for them any more
      const find = async (names) => { const list = read(await jsm.call('listJiraIssueTransitions', { issueIdOrKey: c.key })).transitions || []; return names.map((n) => list.find((x) => x.to?.name?.toLowerCase() === n && x.isAvailable !== false)).find(Boolean); };
      const go = async (move) => {
        const step = { issueIdOrKey: c.key, transitionId: String(move.id) };
        // Jira's "open" lists go by the resolution, not the status, so a finished request needs one too
        let moved = false;
        if (FINISHED.includes(stage)) { try { read(await jsm.call('transitionJiraIssue', { ...step, fields: { resolution: { name: 'Done' } } })); moved = true; } catch { /* this step doesn't take a resolution */ } }
        if (!moved) read(await jsm.call('transitionJiraIssue', step));
      };
      const move = await find(JIRA[stage]);
      if (move) await go(move);
      else if (stage === 'closed') { // Jira often only lets you close what is resolved; some projects have no Closed at all
        const first = c.stage !== 'done' && await find(JIRA.done);
        if (first) { await go(first); const then = await find(JIRA.closed); if (then) await go(then); }
      } else log(`${c.key}: Jira has no step to "${full.status}" from here, so its status stays as it is`);
      c.stage = stage; save(s);
    }
    c.seen = t.updated_at; save(s);
  }

  // ---------- from Jira to us ----------
  const isPublic = (m) => m.jsdPublic !== false; // Jira only marks the private ones
  const same = (a, b) => { const n = (x) => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''); return n(a) === n(b); };
  const value = (v) => (Array.isArray(v) ? v.map(value).filter(Boolean).join(', ') : v && typeof v === 'object' ? v.displayName || v.name || v.value || v.label || '' : String(v ?? ''));
  async function search(jsm, jql, fields) {
    const all = []; let nextPageToken;
    for (let page = 0; page < 10; page++) {
      const r = read(await jsm.call('searchJiraIssuesUsingJql', { jql, maxResults: 100, fields, ...(nextPageToken ? { nextPageToken } : {}) }));
      all.push(...(r.issues || [])); nextPageToken = r.nextPageToken;
      if (!nextPageToken || r.isLast) break;
    }
    return all;
  }
  async function intake(jsm, s, problems) {
    const p = project();
    if (s.intake?.project !== p) { // just switched on: only requests raised from now on
      const [newest] = read(await jsm.call('searchJiraIssuesUsingJql', { jql: `project = "${p}" ORDER BY id DESC`, maxResults: 1, fields: ['summary'] })).issues || [];
      s.intake = { project: p, after: Number(newest?.id || 0), at: [] }; save(s);
      return;
    }
    const known = new Set(Object.values(s.tickets).flatMap((c) => [c.key, ...(c.before || [])]));
    const halfway = Object.entries(s.tickets).filter(([, c]) => c.creating).map(([id]) => `[${id}]`); // copies of ours we haven't got the number of yet
    // the number is compared here: Jira refuses "id > 123" once request 123 has been deleted
    const fresh = (await search(jsm, `project = "${p}" AND created >= -7d AND "Request Type" is not EMPTY AND statusCategory != Done ORDER BY id ASC`, ['summary']))
      .filter((i) => Number(i.id) > s.intake.after && !known.has(i.key) && !halfway.some((h) => String(i.fields?.summary || '').startsWith(h)));
    const perHour = Math.max(1, Number(env.VIT_JIRA_INTAKE_PER_HOUR) || 20);
    for (const i of fresh) {
      s.intake.at = s.intake.at.filter((x) => x > Date.now() - 3600e3);
      if (s.intake.at.length >= perHour) { problems.push(`${perHour} new requests from Jira in an hour is the limit, so the others wait (VIT_JIRA_INTAKE_PER_HOUR)`); break; }
      try {
        const r = read(await jsm.call('getJsmRequest', { issueIdOrKey: i.key }));
        const who = r.reporter?.accountId;
        if (!who) throw new Error('Jira did not say who raised it');
        const u = read(await jsm.call('getJiraUser', { accountId: who }));
        const email = String(u.emailAddress || '').trim().toLowerCase(), name = r.reporter.displayName || u.displayName || 'someone';
        const f = r.requestFields || [], text = (x) => value(f.find((y) => y.fieldId === x)?.value);
        const more = f.filter((y) => !['summary', 'description', 'attachment'].includes(y.fieldId)).map((y) => [y.label, value(y.value)]).filter(([, v]) => v).map(([l, v]) => `${l}: ${v}`);
        const files = f.find((y) => y.fieldId === 'attachment')?.value;
        // made here already, but we stopped before writing it down
        const t = (await sd.search({ limit: 1000 })).find((x) => x.meta?.jira?.key === i.key) || await sd.createTicket({
          summary: String(r.summary || i.key).slice(0, 250), requester: email || `jira:${who}`, channel: 'jira', assignee: 'help-desk-triage', meta: { jira: { key: i.key, url: r.agentUrl || null } },
          description: [text('description') || r.summary, ...more, '', `Raised in Jira Service Management by ${name}${email ? '' : ' (Jira doesn\'t share their email, so ask who they are before anything that depends on it)'} as ${i.key} (${r.requestType?.name || 'request'}).${Array.isArray(files) && files.length ? ' There are attachments in Jira.' : ''} Public replies here are sent to them in Jira.`].join('\n').slice(0, 20000),
        });
        s.tickets[t.id] = { key: i.key, url: r.agentUrl || null, origin: 'jira', reporter: who, in: [], from_jira: [] };
        s.intake.at.push(Date.now()); save(s);
        log(`${i.key} from Jira is now ${t.id}`);
      } catch (e) { problems.push(`${i.key}: ${e.message}`); }
    }
  }
  async function comments(jsm, s, id, c) {
    const all = [];
    for (let startAt = 0; startAt < 200; startAt += 20) {
      const r = read(await jsm.call('listJiraIssueComments', { issueIdOrKey: c.key, view: 'full', maxResults: 20, startAt, orderBy: '-created' }));
      all.push(...(r.comments || []));
      if (r.isLast || !(r.comments || []).length || (c.in && r.comments.every((x) => c.in.includes(String(x.id))))) break;
    }
    if (!c.in) { c.in = all.map((x) => String(x.id)); save(s); return; } // copied before this was switched on: start from now
    for (const m of all.reverse().filter((x) => !c.in.includes(String(x.id)))) {
      const t = await sd.getTicket(id), body = String(m.body || '').trim();
      // our own reply whose number got lost on the way back
      const ours = (t.comments || []).some((x) => x.visibility === 'public' && !c.from_jira?.includes(x.at) && same(inJira(x, t, c), body));
      if (body && !ours) {
        if (c.origin === 'jira' && isPublic(m) && m.author?.accountId === c.reporter) {
          const added = await sd.addComment(id, { body, visibility: 'public', author: `user:${t.requester}` });
          (c.from_jira ||= []).push(added.at); c.stage = null;
          if (['resolved', 'closed'].includes(t.status)) c.reopened = true; // Jira still says done until we move it on
          if (t.status === 'closed') await sd.updateTicket(id, { status: 'in_progress' }); // a reply reopens it
        } else await sd.addComment(id, { body: `${m.author?.displayName || 'Someone'} wrote in Jira (${c.key}${isPublic(m) ? '' : ', private note'}): ${body}`, visibility: 'internal', author: 'jira' });
      }
      c.in.push(String(m.id)); save(s);
    }
  }
  async function changes(jsm, s, problems) {
    const from = Date.now(), mins = Math.min(7 * 1440, Math.ceil((from - (s.intake.looked || from)) / 60000) + 3); // Jira only gives minutes, so look a little further back
    const mine = Object.fromEntries(Object.entries(s.tickets).filter(([, c]) => c.key).map(([id, c]) => [c.key, id]));
    for (const i of await search(jsm, `project = "${s.intake.project}" AND updated >= -${mins}m ORDER BY updated ASC`, ['status'])) {
      const id = mine[i.key], c = s.tickets[id];
      if (!c) continue;
      try {
        await comments(jsm, s, id, c);
        const t = await sd.getTicket(id), closed = i.fields?.status?.statusCategory?.name === 'Done';
        if (!closed && c.reopened) { delete c.reopened; save(s); }
        if (closed && !c.reopened && !FINISHED.includes(c.stage) && !['resolved', 'closed'].includes(t.status)) {
          if (c.origin === 'jira') {
            await sd.addComment(id, { body: `Closed in Jira (${c.key} is "${i.fields.status.name}"), so it's closed here too.`, visibility: 'internal', author: 'jira' });
            await sd.updateTicket(id, { status: 'closed', meta: { doc: { none: `Closed by a person in Jira (${c.key})` } } });
          } else await sd.addComment(id, { body: `${c.key} was moved to "${i.fields.status.name}" in Jira. This ticket is still open here: check whether it's finished.`, visibility: 'internal', author: 'jira' });
          c.stage = 'done'; save(s);
        }
      } catch (e) { problems.push(`${i.key}: ${e.message}`); }
    }
    if (!problems.length) { s.intake.looked = from; save(s); }
  }

  // Deleted in Jira? "Doesn't exist" can also mean we lost access, so only when the project itself still answers.
  async function deleted(jsm, s, t, c, e) {
    if (!c.key || !/does not exist|doesn't exist|not found|no longer exists/i.test(e.message)) return false;
    try { if ((await search(jsm, `project = "${c.key.replace(/-\d+$/, '')}" AND created >= -30d`, ['summary'])).some((i) => i.key === c.key)) return false; read(await jsm.call('getJsmRequestCreationOptions', { projectKey: c.key.replace(/-\d+$/, '') })); } catch { return false; }
    c.gone = true; save(s);
    log(`${c.key} was deleted in Jira, so ${t.id} isn't copied any more`);
    await sd.addComment(t.id, { body: `${c.key} was deleted in Jira, so this ticket isn't copied there any more. The team carries on here.`, visibility: 'internal', author: 'jira-copy' });
    return true;
  }

  return {
    // quick: only what changed here, without asking Jira for news.
    // Run after each check. Never throws and never holds up the team: whatever fails is tried again next time.
    async pass({ quick = false } = {}) {
      if (busy || !on()) return { skipped: true };
      busy = true;
      const done = [];
      try {
        const s = load() || { since: new Date().toISOString(), tickets: {} };
        if (!fs.existsSync(file)) save(s);
        const problems = [];
        if (intakeOn() && !quick) { const jsm = await jira(); await intake(jsm, s, problems); await changes(jsm, s, problems); }
        const wanted = (t) => (t.meta?.jira ? intakeOn() && !!s.tickets[t.id] : copyOn() && t.created_at >= s.since);
        const due = (await sd.search({ limit: 1000 })).filter((t) => (isDemo(t) ? env.VIT_JIRA_DEMO === 'true' : !isWorkflow(t) || (t.type === 'change' && !t.parent)) && t.type !== 'handoff' && wanted(t) && !s.tickets[t.id]?.gone && (s.tickets[t.id]?.seen !== t.updated_at || (t.status === 'closed' && s.tickets[t.id]?.stage === 'done' && s.tickets[t.id].origin !== 'jira'))).reverse(); // oldest first
        const jsm = due.length ? await jira() : null;
        for (const t of due) {
          const c = (s.tickets[t.id] ||= {});
          try { if (!c.key) await create(jsm, s, t, c); await follow(jsm, s, t, c); done.push(c.key); } catch (e) { if (!(await deleted(jsm, s, t, c, e))) problems.push(`${t.id}: ${e.message}`); }
        }
        if (problems.length) throw new Error(problems.join('; ').slice(0, 600));
        if (quick && !due.length) return { copied: done, error: lastError || null };
        if (lastError) log('Jira is working again');
        lastError = '';
      } catch (e) {
        if (e.message !== lastError) log(`Jira: ${e.message}`); // said once, not every minute
        lastError = e.message;
        await hang(); // start afresh next time
      } finally { busy = false; }
      return { copied: done, error: lastError || null };
    },
  };
}
