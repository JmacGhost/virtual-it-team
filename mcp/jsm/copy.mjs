// Copies the team's tickets to Jira Service Management, so people who work in Jira can follow them there.
// One way only: the ticket in our own service desk stays the real one, and nothing in Jira changes it.
//  - a new ticket becomes a Jira request (tickets from before the copy was switched on stay here)
//  - the conversation with the person is added as PRIVATE notes; the agents' internal notes are never copied
//  - the Jira status follows ours
// On with VIT_JIRA_COPY=true (Settings > Team rules). Uses the ATLASSIAN_* keys; the token needs the write scopes.
// What was copied is kept in data/jira-copy.json, so a restart never makes a second request.
import fs from 'node:fs';
import path from 'node:path';
import { isWorkflow } from '../servicedesk/conversation.mjs';
import { createJsm } from './jsm.mjs';

export const COPY_TOOLS = ['getJsmRequestCreationOptions', 'createJsmRequest', 'searchJiraIssuesUsingJql', 'addOrEditJiraIssueComment', 'listJiraIssueTransitions', 'transitionJiraIssue'];
// our status -> the Jira statuses that mean the same, best first (new and triaged: Jira's own starting status)
const STAGE = { in_progress: 'working', escalated: 'escalated', waiting_on_user: 'waiting', resolved: 'done', closed: 'done' };
const JIRA = { working: ['in progress', 'work in progress'], escalated: ['escalated', 'in progress', 'work in progress'], waiting: ['waiting for customer', 'pending'], done: ['resolved', 'done', 'completed', 'closed'] };
const REQUEST_TYPE = /^(get it help|general|it help|ask a question)/i;

const read = (r) => {
  const text = (r.content || []).map((c) => c.text || '').join('');
  if (r.isError) throw new Error(text.slice(0, 300));
  const j = JSON.parse(text);
  return j.data ?? j;
};

export function createJiraCopy({ env, dataDir, sd, log = () => {}, connect = () => createJsm({ env, pass: COPY_TOOLS }) }) {
  const file = path.join(dataDir, 'jira-copy.json');
  const load = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw new Error(`data/jira-copy.json can't be read, so nothing is copied: ${e.message}`); } };
  const save = (s) => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(`${file}.tmp`, JSON.stringify(s, null, 2)); fs.renameSync(`${file}.tmp`, file); };
  const on = () => env.VIT_JIRA_COPY === 'true' && sd.name !== 'jira';
  const project = () => { const p = String(env.VIT_JIRA_COPY_PROJECT || 'IT').trim().toUpperCase(); if (!/^[A-Z][A-Z0-9_]{0,19}$/.test(p)) throw new Error('VIT_JIRA_COPY_PROJECT should be a Jira project key, like IT'); return p; };
  let busy = false, lastError = '';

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
  async function create(jsm, s, t, c) {
    const d = await target(jsm, s);
    // it stopped halfway last time: Jira may already have the request
    if (c.creating) {
      const found = (read(await jsm.call('searchJiraIssuesUsingJql', { jql: `project = "${d.project}" AND summary ~ "\\"${t.id}\\""`, maxResults: 10, fields: ['summary'] })).issues || []).find((i) => String(i.fields?.summary ?? i.summary ?? '').startsWith(`[${t.id}]`));
      if (found) { c.key = found.key; delete c.creating; save(s); return; }
    }
    c.creating = true; save(s);
    const r = read(await jsm.call('createJsmRequest', { serviceDeskId: d.service_desk, requestTypeId: d.request_type, requestFieldValues: {
      summary: `[${t.id}] ${t.summary}`.replace(/\s+/g, ' ').slice(0, 250), description: `${String(t.description || t.summary).slice(0, 20000)}\n\nRaised by ${String(t.requester || 'unknown').replace(/^user:/, '')} with the Virtual IT Team. This is a copy of ${t.id}: the team works on it there.`,
    } }));
    if (!r.issueKey) throw new Error('Jira did not say which request it created');
    c.key = r.issueKey; c.url = r.agentUrl || null; delete c.creating; save(s);
    log(`${t.id} copied to Jira as ${c.key}`);
    await sd.addComment(t.id, { body: `Copied to Jira Service Management as ${c.key}${c.url ? `: ${c.url}` : ''}`, visibility: 'internal', author: 'jira-copy' });
  }
  async function follow(jsm, s, t, c) {
    const full = await sd.getTicket(t.id);
    for (const m of (full.comments || []).filter((x) => x.visibility === 'public' && x.at > (c.copied_to || ''))) {
      const who = String(m.author || '');
      read(await jsm.call('addOrEditJiraIssueComment', { issueIdOrKey: c.key, jsmCommentType: 'internalNote', commentBody: `${/^user:|@/.test(who) ? `${who.replace(/^user:/, '')} wrote` : 'IT replied'}:\n\n${m.body}`.slice(0, 30000) }));
      c.copied_to = m.at; save(s);
    }
    const stage = STAGE[full.status];
    if (stage && stage !== c.stage) {
      const list = read(await jsm.call('listJiraIssueTransitions', { issueIdOrKey: c.key })).transitions || [];
      const move = JIRA[stage].map((n) => list.find((x) => x.to?.name?.toLowerCase() === n && x.isAvailable !== false)).find(Boolean);
      if (move) read(await jsm.call('transitionJiraIssue', { issueIdOrKey: c.key, transitionId: String(move.id) }));
      else log(`${c.key}: Jira has no step to "${full.status}" from here, so its status stays as it is`);
      c.stage = stage; save(s);
    }
    c.seen = t.updated_at; save(s);
  }

  return {
    // Run after each check. Never throws and never holds up the team: whatever fails is tried again next time.
    async pass() {
      if (busy || !on()) return { skipped: true };
      busy = true;
      let jsm = null; const done = [];
      try {
        const s = load() || { since: new Date().toISOString(), tickets: {} };
        if (!fs.existsSync(file)) save(s);
        const due = (await sd.search({ limit: 1000 })).filter((t) => !isWorkflow(t) && t.type !== 'handoff' && t.created_at >= s.since && s.tickets[t.id]?.seen !== t.updated_at).reverse(); // oldest first
        if (!due.length) return { copied: done };
        jsm = connect();
        const problems = [];
        for (const t of due) {
          const c = (s.tickets[t.id] ||= {});
          try { if (!c.key) await create(jsm, s, t, c); await follow(jsm, s, t, c); done.push(c.key); } catch (e) { problems.push(`${t.id}: ${e.message}`); }
        }
        if (problems.length) throw new Error(problems.join('; ').slice(0, 600));
        if (lastError) log('Jira copy is working again');
        lastError = '';
      } catch (e) {
        if (e.message !== lastError) log(`Jira copy: ${e.message}`); // said once, not every minute
        lastError = e.message;
      } finally { busy = false; await jsm?.close().catch(() => {}); }
      return { copied: done, error: lastError || null };
    },
  };
}
