#!/usr/bin/env node
// Ticket listener: wakes the agents as soon as work arrives, so nobody has to ask.
//  - New service-desk tickets  -> Helpdesk Triage (Haiku, low effort) triages and routes each one.
//  - A user replies on a ticket -> the agent who owns it picks the conversation up again and answers.
//  - New joiners/leavers in HR -> the Onboarding Coordinator starts their workflow straight away.
//  - Every WORKFLOW_EVERY_MIN  -> one workflow pass, to move waiting steps along (orders shipping, returns).
//    Skipped when no joiner or leaver has anything outstanding, so an empty pass costs nothing.
//  - Every SUPERVISE_EVERY_MIN -> the Helpdesk Lead reviews tickets that changed or waited too long: right owner, not stuck,
//    human needed? Skipped when there are none. Every VIT_SUPERVISE_FULL_EVERY_HOURS (daily) it checks all open tickets.
//  - Every VIT_ASSET_REVIEW_EVERY_HOURS (weekly) -> the IT Asset Manager reviews the asset register.
//  - Every VIT_ENDPOINT_REVIEW_EVERY_HOURS (weekly) -> the Endpoint Engineer reviews devices and configurations.
//  - Every VIT_NETWORK_REVIEW_EVERY_HOURS (weekly) -> the Network Engineer checks every site and its Wi-Fi.
//
// Usage:  npm run listen            (runs until stopped; load your .env first)
//         npm run listen -- --once  (one check, then exit)
//         npm run listen -- --dry-run --once  (show what it would start, start nothing)
// It also starts the chat + webhook gateway (chat/gateway.mjs) unless CHAT_GATEWAY=off.
// Jobs run side by side (VIT_LISTEN_MAX_PARALLEL at once) and never two at once on the same ticket.
// Jobs a restart cut off are picked up again when it starts (data/listener-jobs.json).
// When the AI itself can't work (usage limit, sign-in, not reachable), jobs wait and are tried again every VIT_AI_RETRY_MIN.
// A job still going after VIT_JOB_TIMEOUT_MIN is stopped, so a stuck agent can't hold its slot.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createJiraBackend } from '../mcp/servicedesk/backends/jira.mjs';
import { createWorkflowEngine } from '../mcp/servicedesk/workflow.mjs';
import { reviewDue } from '../mcp/servicedesk/supervision.mjs';
import { findTicketWork } from '../mcp/servicedesk/conversation.mjs';
import { current } from '../mcp/servicedesk/agents.mjs';
import { createGateway } from '../chat/gateway.mjs';
import { createJiraCopy } from '../mcp/jsm/copy.mjs';
import { createHr } from '../mcp/integrations/lib.mjs';
import { grants } from './access-levels.mjs';
import { agentTrouble, said } from './agent-trouble.mjs';
import { askPrompt, ownRecord } from './ask-team.mjs';
import { readEnv } from './connect.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const args = new Set(process.argv.slice(2));
const ONCE = args.has('--once');
const DRY = args.has('--dry-run');
const POLL_SEC = Number(env.VIT_LISTEN_INTERVAL_SEC || 60);
const WORKFLOW_EVERY_MIN = Number(env.VIT_WORKFLOW_EVERY_MIN || 15);
const SUPERVISE_EVERY_MIN = Number(env.VIT_SUPERVISE_EVERY_MIN || 30);
const MAX_PARALLEL = Number(env.VIT_LISTEN_MAX_PARALLEL || 3);
const dataDir = env.SERVICEDESK_DATA_DIR || path.join(root, 'data');
const stateFile = path.join(dataDir, 'listener-state.json');
const OFFICE_URL = env.OFFICE_URL || 'http://localhost:4317';

const readState = () => { let s; try { s = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { s = {}; } return { tickets: [], people: [], replies: {}, lastWorkflowRun: 0, ...s }; };
const writeState = (s) => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s, null, 2)); };
// kept apart from listener-state.json: it is written when a review finishes, which can be in the middle of a check
const reviewsFile = path.join(dataDir, 'supervision-state.json');
const readReviews = () => { try { return { reviewedAt: 0, fullAt: 0, ...JSON.parse(fs.readFileSync(reviewsFile, 'utf8')) }; } catch { return { reviewedAt: 0, fullAt: 0 }; } };
const writeReviews = (r) => fs.writeFileSync(reviewsFile, JSON.stringify(r, null, 2));
const log = (...m) => console.log(new Date().toLocaleTimeString(), ...m);
const office = (agent, status, text) => fetch(`${OFFICE_URL}/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'status', agent, status, text }) }).catch(() => {});
const teamIdle = () => fetch(`${OFFICE_URL}/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'team-idle' }) }).catch(() => {});

// ---- the service desk ----
const isJira = (env.SERVICEDESK_BACKEND || 'local') === 'jira';
const sd = isJira ? createJiraBackend(env, { dataDir, kbDir: path.join(root, 'kb') }) : createLocalBackend({ dataDir, kbDir: path.join(root, 'kb') });
const workflows = createWorkflowEngine(sd, path.join(root, 'config'));

const jiraCopy = createJiraCopy({ env, dataDir, sd, log, nameOf: (email) => createHr({ env, dataDir }).getPerson(email).name });

// Jira: tickets people raise in Jira itself (not made by the agents) also count as new.
async function newJiraTickets() {
  const auth = 'Basic ' + Buffer.from(`${env.JIRA_EMAIL}:${env.JIRA_API_TOKEN}`).toString('base64');
  const jql = `project = "${env.JIRA_PROJECT_KEY}" AND statusCategory = "To Do" AND issuetype not in subTaskIssueTypes() AND (labels is EMPTY OR labels != "virtual-it-team") AND created >= -7d ORDER BY created ASC`;
  const res = await fetch(`${env.JIRA_BASE_URL.replace(/\/$/, '')}/rest/api/3/search/jql`, {
    method: 'POST', headers: { authorization: auth, accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ jql, maxResults: 50, fields: ['summary'] }),
  });
  if (!res.ok) throw new Error(`Jira search failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).issues.map((i) => ({ kind: 'new', ticket: { id: i.key, summary: i.fields.summary } }));
}

// ---- when the AI itself can't work: keep the work, try one job now and then, carry on when it succeeds ----
let trouble = null, pausedUntil = 0;
function pause(t) {
  const ms = Math.max(1000, (Number(env.VIT_AI_RETRY_MIN) || 10) * 60000);
  if (trouble?.short !== t.short) log(`${t.short}: the team's work waits, and is tried again every ${Math.round(ms / 6000) / 10} min`);
  trouble = t; pausedUntil = Date.now() + ms;
  if (!ONCE) setTimeout(pump, ms + 50);
}
function works() { if (trouble) { log('The AI is working again: carrying on'); trouble = null; pausedUntil = 0; setTimeout(pump, 0); } }

// "Push tasks" in the office: what is waiting, and trying it now instead of at the next retry
const tasks = {
  state: () => ({ working: active, waiting: queue.length, problem: trouble?.short || null, retry_at: trouble && pausedUntil > Date.now() ? new Date(pausedUntil).toISOString() : null }),
  push() {
    log(`Push tasks: ${queue.length} waiting`);
    pausedUntil = 0;
    pump();
    tick().catch((e) => log(`check: ${e.message}`)); // and anything new on the desk
    return tasks.state();
  },
};

// ---- running an agent ----
let running = 0;
const jobsOf = {}; // agent -> jobs running now
// Limits for each job, read every time so a change in Settings applies to the next one. 0 = no limit.
const limit = (key, fallback) => { const n = Number(env[key] || fallback); return Number.isFinite(n) && n > 0 ? n : 0; };
const KILL_GRACE_MS = 10000;
// Vendors' own MCP servers (config/extra-mcp-servers.json): each agent gets only the tools for its access level.
function extraTools(agent) {
  try {
    const x = JSON.parse(fs.readFileSync(path.join(root, 'config/extra-mcp-servers.json'), 'utf8')).servers || {};
    return (grants(x)[agent] || []).map((t) => t.replace(/__\*$/, ''));
  } catch { return []; }
}
// Which AI runs the agents: Claude Code (default) or scripts/agent-runner.mjs for OpenRouter, OpenAI, Gemini, Kimi,
// DeepSeek, Azure OpenAI and OpenAI-compatible servers (VIT_AI_PROVIDER in .env). Read for every job, so a change
// saved in Settings applies to the next job without a restart.
const runnerOn = () => !['claude', 'anthropic', ''].includes(String(env.VIT_AI_PROVIDER || 'claude').trim().toLowerCase());
function agentCommand(agent, prompt, allowed, { effort, builtins } = {}) {
  if (runnerOn()) return [process.execPath, [path.join(root, 'scripts/agent-runner.mjs'), '--agent', agent, '--prompt', prompt, '--allowed', allowed.join(','), ...(builtins ? ['--builtins', builtins.join(',')] : [])]];
  const cmd = ['-p', prompt, '--agent', agent, ...(builtins ? ['--tools', builtins.join(',')] : []), '--allowedTools', ...allowed];
  if (effort) cmd.push('--effort', effort);
  return [env.CLAUDE_BIN || 'claude', cmd];
}
const WAIT = 'wait'; // what runClaude gives back when the job has to wait for the AI
// AI use per ticket (tokens and cost from Claude's own report), kept beside the tickets so recording it never
// changes a ticket (no wake-ups, no Jira updates). The office shows it on each ticket.
const usageFile = path.join(dataDir, 'ai-usage.json');
function recordUsage(ticket, agent, j) {
  if (!/^[A-Z][A-Z0-9]*-\d+$/.test(String(ticket || ''))) return;
  const m = Object.values(j.modelUsage || {}), sum = (k) => m.reduce((n, x) => n + (x[k] || 0), 0);
  const input = sum('inputTokens'), output = sum('outputTokens'), cacheRead = sum('cacheReadInputTokens'), cacheWrite = sum('cacheCreationInputTokens');
  let all = {}; try { all = JSON.parse(fs.readFileSync(usageFile, 'utf8')); } catch {}
  const u = all[ticket] ||= { runs: 0, tokens: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, cost_usd: 0, agents: {} };
  Object.assign(u, { runs: u.runs + 1, input: u.input + input, output: u.output + output, cache_read: u.cache_read + cacheRead, cache_write: u.cache_write + cacheWrite,
    cost_usd: Math.round((u.cost_usd + (j.total_cost_usd || 0)) * 10000) / 10000, updated_at: new Date().toISOString() });
  u.tokens = u.input + u.output + u.cache_read + u.cache_write; u.agents[agent] = (u.agents[agent] || 0) + 1;
  try { fs.writeFileSync(`${usageFile}.tmp`, JSON.stringify(all, null, 2)); fs.renameSync(`${usageFile}.tmp`, usageFile); } catch (e) { log(`couldn't record AI use: ${e.message}`); }
}
function runClaude(label, agent, prompt, effort, ticket = null) {
  agent = current(agent); // a ticket or saved job may still name a role that was folded into another
  const [bin, cmd] = agentCommand(agent, prompt, ['mcp__servicedesk', 'mcp__integrations', 'mcp__network', 'mcp__security', ...extraTools(agent), 'Agent', 'Read', 'Grep', 'Glob', 'WebFetch'], { effort });
  const maxUsd = limit('VIT_JOB_MAX_USD', 0);
  if (maxUsd && !runnerOn()) cmd.push('--max-budget-usd', String(maxUsd));
  const json = !runnerOn(); // Claude reports its tokens and cost at the end; the text still goes to the log
  if (json) cmd.push('--output-format', 'json');
  const maxMin = limit('VIT_JOB_TIMEOUT_MIN', 60);
  if (DRY) { log(`[dry-run] would start ${agent}: ${label}`); return Promise.resolve(0); }
  running++; jobsOf[agent] = (jobsOf[agent] || 0) + 1;
  log(`starting ${agent}: ${label}`);
  return new Promise((resolve) => {
    const p = spawn(bin, cmd, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, VIT_AGENT_JOB: agent } });
    let kill = null, timedOut = false, tail = '', out = '';
    const keep = (to) => (c) => { to.write(c); tail = (tail + c).slice(-4000); };
    if (json) p.stdout.on('data', (c) => { out += c; if (out.length > 2e6) out = out.slice(-2e6); }); else p.stdout.on('data', keep(process.stdout));
    p.stderr.on('data', keep(process.stderr));
    const report = () => { // print what the agent said, and count what it used
      if (!json) return;
      let j = null; try { j = JSON.parse(out.trim().split('\n').filter((l) => l.startsWith('{')).at(-1) || ''); } catch {}
      const text = j ? String(j.result ?? '') : out;
      if (text) { process.stdout.write(text.endsWith('\n') ? text : text + '\n'); tail = (tail + text).slice(-4000); }
      if (j) recordUsage(ticket, agent, j);
    };
    const timer = maxMin ? setTimeout(() => {
      timedOut = true;
      log(`${agent} is still on ${label} after ${maxMin} min: stopping it (VIT_JOB_TIMEOUT_MIN)`);
      p.kill('SIGTERM');
      kill = setTimeout(() => p.kill('SIGKILL'), KILL_GRACE_MS); // it ignored the polite stop
    }, Math.min(maxMin * 60000, 2 ** 31 - 1)) : null;
    // say so when the job ends, however it ends: Claude's own hooks don't report a failed run (no sign-in, weekly limit),
    // and an agent left as "working" would stop Settings > Restart. With no jobs left, nobody is working.
    const end = (text) => {
      clearTimeout(timer); clearTimeout(kill); running--; jobsOf[agent]--;
      if (!jobsOf[agent]) office(agent, 'idle', text);
      if (!running && !asking) teamIdle();
    };
    p.on('error', (e) => { end(`Could not start: ${label}`); log(`could not start ${runnerOn() ? 'the agent runner' : 'claude'}: ${e.message}`); resolve(1); });
    p.on('exit', (code) => setTimeout(() => { // a moment for the last words to arrive
      report();
      const t = code !== 0 && !timedOut ? agentTrouble(tail) : null;
      if (t) { end(`Waiting: ${t.short}`); log(`${agent} could not work on ${label}: ${t.short}`); pause(t); return resolve(WAIT); }
      if (code === 0) works();
      end(timedOut ? `Stopped after ${maxMin} min: ${label} needs a look` : code === 0 ? `Finished ${label}` : `Could not finish ${label}`);
      log(`${agent} ${timedOut ? 'was stopped on' : 'finished'} ${label} (exit ${code})`);
      resolve(code);
    }, 50));
  });
}

// ---- questions for the IT team from the test chat: answered read-only, no ticket ----
// Runs the Helpdesk Lead with only reading tools (files, KB, ticket search). It can't create, change or comment
// on tickets or touch any system: anything else is denied in print mode.
const ASK_TOOLS = ['Read', 'Grep', 'Glob', 'mcp__servicedesk__servicedesk_search', 'mcp__servicedesk__servicedesk_get_ticket', 'mcp__servicedesk__servicedesk_kb_search', 'mcp__servicedesk__servicedesk_brain_recall'];
let asking = 0;
// senior IT (SENIOR_IT_EMAIL, else senior.it@<company domain>, as the chat gateway does) get the rule and the file
// it comes from; everyone else gets a plain answer, as a helpdesk would give it.
const seniorIt = () => {
  const set = String(env.SENIOR_IT_EMAIL || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (set.length) return set;
  try { return [`senior.it@${String(createHr({ env, dataDir }).listPeople()[0]?.work_email || 'it@contoso.com').split('@')[1]}`]; } catch { return []; }
};
function askTeam(q) {
  if (DRY) return Promise.resolve({ answer: '(dry run: the team would answer here)', by: 'help-desk-lead' });
  if (asking >= 2) return Promise.reject(new Error('The team is already answering two questions. Ask again in a minute.'));
  const user = String(q.user || '').toLowerCase();
  const prompt = askPrompt(q, { senior: seniorIt().includes(user), me: ownRecord(createHr({ env, dataDir }), user) });
  const [bin, cmd] = agentCommand('help-desk-lead', prompt, ASK_TOOLS, { effort: 'low', builtins: ['Read', 'Grep', 'Glob'] });
  if (!runnerOn()) cmd.push('--permission-mode', 'default');
  asking++;
  office('help-desk-lead', 'working', `Answering a question from ${q.user}`);
  log(`answering a question from ${q.user}`);
  return new Promise((resolve, reject) => {
    let out = '', err = '';
    const p = spawn(bin, cmd, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, VIT_AGENT_JOB: 'help-desk-lead' } });
    const timer = setTimeout(() => p.kill('SIGTERM'), Number(env.VIT_ASK_TIMEOUT_SEC || 240) * 1000);
    p.stdout.on('data', (c) => { out += c; });
    p.stderr.on('data', (c) => { err += c; });
    p.on('error', (e) => { clearTimeout(timer); asking--; reject(new Error(`could not start claude: ${e.message}`)); });
    p.on('exit', (code) => setTimeout(() => { // a moment for the last words to arrive
      clearTimeout(timer); asking--;
      office('help-desk-lead', 'idle', 'Answered a question');
      if (code === 0 && out.trim()) { works(); return resolve({ answer: out.trim(), by: 'help-desk-lead' }); }
      const t = agentTrouble(`${err}\n${out}`), why = (said(out).at(-1) || said(err).at(-1) || '').slice(0, 200);
      log(`could not answer the question (exit ${code}): ${t?.short || why || 'no reason given'}`);
      if (t) pause(t);
      reject(new Error(t ? t.person : `The team couldn't answer just now${why ? `: ${why}` : ''}.`));
    }, 50));
  });
}

// ---- job queue: up to MAX_PARALLEL at once, one at a time per ticket ----
const queue = [];
const busyTickets = new Set();
let active = 0;
// What is queued or running is also written down, so a restart in the middle doesn't lose it (a ticket is marked as
// handed out when its job is queued). The desk review isn't: it's due again soon anyway.
const jobsFile = path.join(dataDir, 'listener-jobs.json');
const MAX_RESUMES = 2; // a job that was cut off more often than this goes to a person
const jobs = new Map(); // label + prompt (two handoffs back on one ticket share a label) -> { ticket, job: [label, agent, prompt, effort], started, resumed }
const saveJobs = () => {
  try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(`${jobsFile}.tmp`, JSON.stringify([...jobs.values()], null, 2)); fs.renameSync(`${jobsFile}.tmp`, jobsFile); }
  catch (e) { log(`can't write down the jobs, so a restart would lose them: ${e.message}`); } // the work itself goes on
};
function enqueue({ ticket, job, run, resumed = 0, waited = false }) {
  if (!job || DRY) queue.push({ ticket, run: run || (() => runClaude(...job)) });
  else {
    const [label, agent, prompt, effort] = job, key = `${label}\n${prompt}`;
    if (jobs.has(key)) return; // the same job is already being picked up again
    const entry = { ticket, job, started: false, resumed, waited };
    jobs.set(key, entry); saveJobs();
    const item = { ticket, run: async () => {
      entry.started = true; saveJobs();
      let code;
      try {
        code = await runClaude(label, agent, resumed || entry.waited ? 'You may have started on this before the team was stopped, so part of it may be done already. Read the ticket and its comments first, do only what is still missing, ' +
          `and don't send the same message or raise the same request twice. The job was:\n${prompt}` : prompt, effort, ticket);
      } finally {
        if (code === WAIT) { Object.assign(entry, { started: false, waited: true }); if (!ONCE) queue.push(item); } // not its fault: it keeps its place in the file
        else jobs.delete(key);
        saveJobs();
      }
      return code;
    } };
    queue.push(item);
  }
  pump();
}
// At the start: carry on with what a restart cut off.
async function resumeJobs() {
  let left;
  try { left = JSON.parse(fs.readFileSync(jobsFile, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') log(`unfinished jobs can't be read: ${e.message}`); return; }
  const again = [];
  for (const e of left) {
    const isTicket = /-\d+$/.test(e.ticket || '');
    let t = null;
    if (isTicket) { try { t = await sd.getTicket(e.ticket); } catch { /* can't tell: carry on with it */ } }
    if (t && (t.status === 'closed' || (t.type === 'handoff' && t.status === 'resolved'))) continue; // finished after all
    const resumed = (e.resumed || 0) + (e.started ? 1 : 0);
    if (resumed > MAX_RESUMES) {
      log(`${e.job[0]} was cut off ${resumed} times, so it isn't started again`);
      if (t) { try { await sd.addComment(t.id, { body: `The team was restarted ${resumed} times while ${e.job[1]} was working on this, so it has stopped. Please check it.`, visibility: 'internal', author: 'listener' }); } catch { /* it's in the log */ } }
      continue;
    }
    again.push({ ...e, resumed });
  }
  jobs.clear(); saveJobs();
  for (const e of again) { log(`picking up after the restart: ${e.job[0]}`); enqueue(e); }
}
function pump() {
  if (!ONCE && Date.now() < pausedUntil) return;
  while (active < (trouble ? 1 : MAX_PARALLEL)) { // one job first, to see if the AI is back
    const i = queue.findIndex((j) => !j.ticket || !busyTickets.has(j.ticket));
    if (i < 0) return;
    const job = queue.splice(i, 1)[0];
    active++;
    if (job.ticket) busyTickets.add(job.ticket);
    job.run().finally(() => { active--; if (job.ticket) busyTickets.delete(job.ticket); pump(); });
  }
}
const queued = (ticket) => busyTickets.has(ticket) || queue.some((j) => j.ticket === ticket);

async function check() {
  const state = readState();
  let n = 0;

  // 1. new tickets -> triage; user replies -> the agent who owns the ticket
  try {
    const work = [...(isJira ? await newJiraTickets() : []), ...(await findTicketWork(sd, state))];
    for (const w of work) {
      const t = w.ticket;
      if (queued(t.id)) continue; // already being worked: pick the reply up on the next check
      if (w.kind === 'new') {
        if (state.tickets.includes(t.id)) continue;
        state.tickets.push(t.id);
        if (t.meta?.senior_it_task) { // senior IT gave the team a task: the Helpdesk Lead splits it up, not triage
          office('help-desk-lead', 'briefing', `Task from senior IT ${t.id}: ${t.summary}`);
          enqueue({ ticket: t.id, job: [`${t.id} senior IT task`, 'help-desk-lead',
            `Senior IT (${t.requester}) has given the IT team a task on ticket ${t.id}: "${t.description.slice(0, 1500)}". ` +
            'First recall what the team knows (servicedesk_brain_recall). Set the ITIL record type, then plan the work and hand each part to the right agent with servicedesk_handoff ' +
            '(parts that can run at the same time go out together). Reply to senior IT with one short public comment on the ticket: who is doing what and when they will hear back. ' +
            'Anything that changes a system still needs its own change request (servicedesk_change_request) for senior IT to approve. ' +
            'When the handoffs come back, send senior IT a short summary as a public comment, document it (servicedesk_document_fix, or no_doc_reason) and resolve the ticket.', 'medium'] });
          n++;
          continue;
        }
        office('help-desk-triage', 'briefing', `New ticket ${t.id}: ${t.summary}`);
        enqueue({ ticket: t.id, job: [t.id, 'help-desk-triage', `New ticket ${t.id} has arrived: "${t.summary}". Triage it and route it, following your instructions.`, 'low'] });
      } else {
        state.replies[t.id] = w.comment.at;
        if (String(w.comment.author || '').startsWith('senior-it:')) {
          const who = w.comment.author.slice('senior-it:'.length);
          office(w.agent, 'briefing', `${t.id}: a note from senior IT`);
          enqueue({ ticket: t.id, job: [`${t.id} (senior IT note)`, w.agent,
            `Senior IT (${who}) added an internal note on ticket ${t.id} ("${t.summary}", status ${t.status}): "${w.comment.body.slice(0, 1500)}". ` +
            'Read the ticket and all its comments, then carry on with it in the light of the note. The note can settle a question the team asked a human on this ticket ' +
            '(for example that a step is allowed), but it is not approval for a change: changes still need a change request that senior IT approves. ' +
            'Tell the person on the ticket what happens next with a public comment if it affects them.', 'medium'] });
          n++;
          continue;
        }
        office(w.agent, 'briefing', `${t.id}: the user replied`);
        enqueue({ ticket: t.id, job: [`${t.id} (user replied)`, w.agent,
          `The user replied on ticket ${t.id} ("${t.summary}", status ${t.status}): "${w.comment.body.slice(0, 1500)}". ` +
          'Read the ticket and all its comments, then carry on helping them: answer with a public comment (user-comms skill, at most two steps or questions). ' +
          'If you need more from them, set the status to waiting_on_user. If it was resolved but they say it still doesn\'t work, set it back to in_progress and keep going. ' +
          'If they confirm it\'s fixed, thank them and set the status to closed. Escalate to help-desk-lead if you are stuck.', 'medium'] });
      }
      n++;
    }
  } catch (e) { log(`ticket check failed: ${e.message}`); }

  // 2. new joiners/leavers in HR -> start their workflow now; otherwise a regular pass for waiting steps
  let peopleChanged = false;
  let people = null; // stays null if HR can't be read
  try {
    const hr = createHr({ env, dataDir });
    people = [...hr.listNewHires(), ...hr.listLeavers()];
    for (const p of people) {
      const key = `${p.key}:${p.status}`;
      if (!state.people.includes(key)) { state.people.push(key); peopleChanged = true; const what = `${p.status === 'leaving' ? 'Leaver' : 'New starter'} in HR: ${p.name}`; office('main', 'briefing', `${what}. Over to the Onboarding Coordinator`); office('onboarding-coordinator', 'briefing', what); }
    }
  } catch (e) { log(`HR check failed: ${e.message}`); }
  const due = Date.now() - (state.lastWorkflowRun || 0) > WORKFLOW_EVERY_MIN * 60000;
  if ((peopleChanged || due) && !queued('workflows')) {
    state.lastWorkflowRun = Date.now();
    // a regular pass only starts the agent when something is outstanding; if we can't tell, it runs
    let needed = true;
    if (!peopleChanged && people) {
      try { needed = await workflows.needsPass(people); } catch (e) { log(`workflow check failed, running the pass anyway: ${e.message}`); }
    }
    if (needed) { enqueue({ ticket: 'workflows', job: [peopleChanged ? 'new HR changes' : 'scheduled pass', 'onboarding-coordinator',
      'Run the onboarding and offboarding workflows now, following the onboarding-workflow skill. Hand steps that run at the same time to their agents together. Finish with a short report.'] });
    n++; }
  }
  // 2b. senior IT decided a change request -> wake the agent that raised it, so the work carries on (or stops)
  try {
    state.changes = state.changes || {};
    const decided = (await sd.search({ limit: 100 })).filter((t) => t.type === 'change' && t.meta?.change?.decision && !state.changes[t.id]);
    for (const t of decided) {
      const c = t.meta.change, agent = c.requested_by || 'help-desk-lead';
      state.changes[t.id] = c.decision;
      office(agent, 'briefing', `Senior IT ${c.decision} change ${t.id}`);
      enqueue({ ticket: c.related_ticket || t.id, job: [`${t.id} ${c.decision}`, agent,
        `Senior IT (${c.decided_by}) ${c.decision} change request ${t.id} ("${t.summary}")${c.related_ticket ? ` raised from ${c.related_ticket}` : ''}${c.reason ? `. Reason: ${c.reason}` : ''}. ` +
        'Read both tickets. If approved, carry on with only what the change request described, within your own rules, and update the original ticket. ' +
        'If rejected, don\'t make the change: tell the requester kindly on the original ticket and suggest what they can do instead.', 'low'] });
      n++;
    }
  } catch (e) { log(`change check failed: ${e.message}`); }
  // 2c. handoffs between agents: a new handoff wakes the agent it was given to; a finished one wakes the agent who handed it over
  try {
    state.handoffs = state.handoffs || {};
    const hs = (await sd.search({ limit: 200 })).filter((t) => t.type === 'handoff' && t.meta?.handoff);
    for (const t of hs) {
      const h = t.meta.handoff, seen = state.handoffs[t.id];
      const done = ['resolved', 'closed'].includes(t.status);
      if (!seen && !done) {
        state.handoffs[t.id] = 'open';
        office(h.to, 'briefing', `Handoff from ${h.from} on ${t.parent}: ${h.task.slice(0, 80)}`);
        enqueue({ ticket: t.id, job: [`${t.id} handoff`, h.to,
          `${h.from} handed you part of ticket ${t.parent} (handoff ${t.id}): "${h.task.slice(0, 1500)}". ` +
          'First recall what the team knows (servicedesk_brain_recall). Read the main ticket and its comments, then do your part within your own rules' +
          (h.user_facing ? '. You are the one keeping the end user updated on the main ticket now: public comments there (user-comms skill)' : '') +
          `. Anything that changes a system goes to senior IT with servicedesk_change_request. When your part is done, call servicedesk_handoff_done (or status "returned" with why), and add anything new to the brain with servicedesk_brain_learn.`, 'medium'] });
        n++;
      } else if (done && seen !== 'done') {
        state.handoffs[t.id] = 'done';
        if (!seen && Date.now() - Date.parse(t.updated_at || 0) > 86400e3) continue; // old handoff from before the listener ran
        office(h.from, 'briefing', `${h.to} finished handoff ${t.id} on ${t.parent}`);
        enqueue({ ticket: t.parent, job: [`${t.parent} handoff back`, h.from,
          `${h.to} finished the handoff ${t.id} you gave them on ticket ${t.parent}${h.outcome ? `: "${h.outcome.slice(0, 1000)}"` : ''}. ` +
          'Read the ticket and carry on. If every part is done and the user is helped, document the fix (servicedesk_document_fix), add what the team learned (servicedesk_brain_learn), and resolve the ticket.', 'low'] });
        n++;
      }
    }
  } catch (e) { log(`handoff check failed: ${e.message}`); }
  // 3. the Helpdesk Lead reviews the desk: right owners, nothing stuck, humans brought in when needed
  if (SUPERVISE_EVERY_MIN > 0 && Date.now() - (state.lastSupervision || 0) > SUPERVISE_EVERY_MIN * 60000 && !queued('supervision')) {
    try {
      state.lastSupervision = Date.now();
      const last = readReviews();
      const { full, tickets } = reviewDue(await sd.search({ limit: 1000 }), { ...last, fullEveryMs: limit('VIT_SUPERVISE_FULL_EVERY_HOURS', 24) * 3600e3 });
      if (tickets.length) {
        office('help-desk-lead', 'briefing', `Reviewing ${tickets.length} ${full ? 'open' : 'changed or waiting'} ticket(s)`);
        const scope = full ? `This is the full review: check all ${tickets.length} open tickets: ${tickets.map((t) => t.id).join(', ')}. You don't need to search for them.`
          : `Check only these tickets, which changed or have waited too long since your last review: ${tickets.map((t) => t.id).join(', ')}. Leave the other open tickets alone.`;
        enqueue({ ticket: 'supervision', run: async () => {
          const startedAt = Date.now();
          const code = await runClaude(full ? 'full desk review' : `desk review (${tickets.length} ticket(s))`, 'help-desk-lead',
            `Do a supervision pass of the helpdesk now, following your instructions. ${scope} Check each has the right owner, is moving, and goes to a human when it should. Finish with a short report.`, 'low');
          // counted from when it finishes, so the Lead's own notes don't start another review; a failed review is tried again
          if (code === 0 && !DRY) { const at = Date.now(); writeReviews({ startedAt, reviewedAt: at, fullAt: full ? at : last.fullAt }); }
          return code;
        } });
        n++;
      }
    } catch (e) { log(`supervision check failed: ${e.message}`); }
  }
  // 4. the IT Asset Manager reviews the asset register (refresh due, broken, missing details, leavers' devices)
  const ASSET_EVERY_H = Number(env.VIT_ASSET_REVIEW_EVERY_HOURS || 168);
  if (ASSET_EVERY_H > 0 && Date.now() - (state.lastAssetReview || 0) > ASSET_EVERY_H * 3600e3 && !queued('assets')) {
    state.lastAssetReview = Date.now();
    office('it-asset-manager', 'briefing', 'Reviewing the asset register');
    enqueue({ ticket: 'assets', job: ['asset review', 'it-asset-manager', 'Review the asset register now, following your instructions (assets_review). Finish with a short report.', 'low'] });
    n++;
  }
  // 5. the Endpoint Engineer reviews device management and opens a project checklist for a person
  const EP_EVERY_H = Number(env.VIT_ENDPOINT_REVIEW_EVERY_HOURS || 168);
  if (EP_EVERY_H > 0 && Date.now() - (state.lastEndpointReview || 0) > EP_EVERY_H * 3600e3 && !queued('endpoints')) {
    state.lastEndpointReview = Date.now();
    office('endpoint-engineer', 'briefing', 'Reviewing devices and configurations');
    enqueue({ ticket: 'endpoints', job: ['endpoint review', 'endpoint-engineer', 'Do your endpoint review now, following your instructions. Finish with a short report.', 'low'] });
    n++;
  }
  // 6. the Network Engineer checks every site (offline devices, firmware, Wi-Fi security) and adds work to a checklist
  const NET_EVERY_H = Number(env.VIT_NETWORK_REVIEW_EVERY_HOURS || 168);
  if (NET_EVERY_H > 0 && Date.now() - (state.lastNetworkReview || 0) > NET_EVERY_H * 3600e3 && !queued('network')) {
    state.lastNetworkReview = Date.now();
    office('network-engineer', 'briefing', 'Checking sites and Wi-Fi');
    enqueue({ ticket: 'network', job: ['network review', 'network-engineer', 'Do your network review now, following your instructions. Finish with a short report.', 'low'] });
    n++;
  }
  // 7. security: the Security Engineer's weekly threat briefing and posture review
  const SEC_DIGEST_H = Number(env.VIT_SECURITY_BRIEFING_EVERY_HOURS || 168);
  if (SEC_DIGEST_H > 0 && Date.now() - (state.lastSecurityBriefing || 0) > SEC_DIGEST_H * 3600e3 && !queued('sec-briefing')) {
    state.lastSecurityBriefing = Date.now();
    office('security-engineer', 'briefing', 'Reading this week\'s threat landscape');
    enqueue({ ticket: 'sec-briefing', job: ['threat briefing', 'security-engineer', 'Do your weekly threat briefing now, following your instructions. Finish with a short report.', 'low'] });
    n++;
  }
  const SEC_POSTURE_H = Number(env.VIT_SECURITY_REVIEW_EVERY_HOURS || 168);
  if (SEC_POSTURE_H > 0 && Date.now() - (state.lastSecurityReview || 0) > SEC_POSTURE_H * 3600e3 && !queued('sec-posture')) {
    state.lastSecurityReview = Date.now();
    office('security-engineer', 'briefing', 'Reviewing security posture');
    enqueue({ ticket: 'sec-posture', job: ['security posture review', 'security-engineer', 'Do your weekly security posture review now, following your instructions. Finish with a short report.', 'low'] });
    n++;
  }
  // 8. ITIL problem management: the Incident Manager looks for incidents that keep coming back
  const PROB_H = Number(env.VIT_PROBLEM_REVIEW_EVERY_HOURS || 168);
  if (PROB_H > 0 && Date.now() - (state.lastProblemReview || 0) > PROB_H * 3600e3 && !queued('problems')) {
    state.lastProblemReview = Date.now();
    office('incident-manager', 'briefing', 'Looking for recurring incidents (problem review)');
    enqueue({ ticket: 'problems', job: ['problem review', 'incident-manager', 'Do your weekly problem review now, following the problem-management skill. Finish with a short report.', 'low'] });
    n++;
  }
  state.tickets = state.tickets.slice(-2000);
  if (!DRY) writeState(state); // a dry run changes nothing
  return n;
}

if (!DRY) await resumeJobs();
log(`Ticket listener on (${env.SERVICEDESK_BACKEND || 'local'} service desk). Checking every ${POLL_SEC}s${DRY ? ', dry run' : ''}.`);
if (!ONCE && !DRY && env.CHAT_GATEWAY !== 'off') {
  // a chat or webhook message starts the agents straight away instead of waiting for the next check
  let soon = null;
  const wake = () => { clearTimeout(soon); soon = setTimeout(() => tick(), 300); };
  await createGateway({ env, sd, dataDir, log, onMessage: wake, onAsk: askTeam, tasks, office: (e) => fetch(`${OFFICE_URL}/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'chat', ...e }) }).catch(() => {}) }).start();
}
let checking = false;
let again = false;
// Settings saved in the office (guard rails, keys) land in .env: pick them up before each check, so agents
// started from now on see them (the AI engine and its key too). Timers and the chat gateway still need a restart.
const envFile = path.join(root, '.env');
let envSeen = 0;
let envBefore = null;
// only keys whose value changed in the file are applied, so values set by Docker/compose still win otherwise
function reloadEnv() {
  try {
    const st = fs.statSync(envFile);
    if (st.mtimeMs === envSeen) return;
    envSeen = st.mtimeMs;
    const fresh = readEnv(fs.readFileSync(envFile, 'utf8'));
    if (envBefore) {
      const changed = [];
      for (const k of Object.keys(envBefore)) if (!(k in fresh)) { delete env[k]; changed.push(k); }
      for (const [k, v] of Object.entries(fresh)) if (envBefore[k] !== v) { env[k] = v; changed.push(k); }
      if (changed.length) log(`Settings changed: reloaded ${changed.length} value(s) from .env`);
    }
    envBefore = fresh;
  } catch { /* no .env: keep what we started with */ }
}
const tick = async () => {
  if (checking) { again = true; return; } // checks are quick; agents keep running in the background between checks
  checking = true;
  reloadEnv();
  try {
    const n = await check();
    if (!DRY) { const copying = jiraCopy.pass(); if (ONCE) await copying; } // in the background: a slow Jira never holds up the team
    if (ONCE) {
      while (active || queue.length) await new Promise((r) => setTimeout(r, 200));
      log(`done: ${n} job(s)`); process.exit(0);
    }
  } finally { checking = false; if (again) { again = false; setTimeout(() => tick(), 0); } }
};
await tick();
if (!ONCE) setInterval(tick, POLL_SEC * 1000);
// a reply or a closed ticket shows in Jira within seconds, not at the next check
if (!ONCE && !DRY && !isJira) {
  let seen = 0;
  setInterval(async () => {
    try { const at = fs.statSync(path.join(dataDir, 'tickets.json')).mtimeMs; if (at !== seen && !(await jiraCopy.pass({ quick: true })).skipped) seen = at; } catch { /* no tickets yet */ }
  }, 5000);
}
