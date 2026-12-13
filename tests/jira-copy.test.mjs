import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createJiraCopy } from '../mcp/jsm/copy.mjs';

const MAYA = 'maya.patel@contoso.com', wait = () => new Promise((r) => setTimeout(r, 4));
// a pretend Jira that answers the way the real one did
function setup(env = { VIT_JIRA_COPY: 'true' }) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-copy-')), sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const jira = { issues: [], calls: [], fail: null }, logs = [];
  const to = { 891: 'In Progress', 851: 'Waiting for customer', 921: 'Escalated', 761: 'Resolved', 931: 'In Progress', 941: 'Closed' };
  const ways = (i) => (i.status === 'Closed' ? [] : i.status === 'Resolved' ? ['931', ...(jira.noClosed ? [] : ['941'])] : ['891', '851', '921', '761']); // like the real one
  const call = async (name, a) => {
    jira.calls.push(name); if (jira.fail === name) throw new Error('Jira is down');
    const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify({ data }) }] }), i = jira.issues.find((x) => x.key === a.issueIdOrKey);
    if (a.issueIdOrKey && !i) return ok({ error: true, message: 'Issue does not exist or you do not have permission to see it.' });
    if (name === 'getJsmRequestCreationOptions') return ok({ serviceDesk: { id: '1' }, requestTypes: [{ id: '4', name: 'Onboard new employees' }, { id: '1', name: 'Get IT help' }] });
    if (name === 'createJsmRequest') { const x = { key: `IT-${jira.issues.length + 1}`, type: a.requestTypeId, ...a.requestFieldValues, comments: [], status: 'Waiting for support' }; jira.issues.push(x); if (jira.lose) { jira.lose = false; throw new Error('connection lost'); } return ok({ issueKey: x.key, agentUrl: `https://j/${x.key}` }); }
    if (name === 'searchJiraIssuesUsingJql') return ok({ issues: jira.issues.map((x) => ({ key: x.key, fields: { summary: x.summary } })) });
    if (name === 'addOrEditJiraIssueComment') { i.comments.push(a); return ok({}); }
    if (name === 'listJiraIssueTransitions') return ok({ transitions: ways(i).map((id) => ({ id, to: { name: to[id] }, isAvailable: true })) });
    if (name === 'transitionJiraIssue' && jira.refuse) return ok({ message: 'Jira rejected it', error: 'TRANSITION_FAILED', problems: [{ reason: 'not allowed' }] });
    if (name === 'transitionJiraIssue') { if (a.fields && jira.noResolution) return ok({ message: 'Jira rejected the transition request', error: 'TRANSITION_FAILED', status: 400, problems: [{ field: 'resolution', reason: 'The selected resolution is invalid.' }] }); /* like the real one: a refusal that looks like an answer */ assert.ok(ways(i).includes(a.transitionId)); i.status = to[a.transitionId]; i.resolution = a.fields?.resolution?.name; return ok({}); }
    assert.fail(name);
  };
  const make = (more) => createJiraCopy({ env, dataDir: d, sd, log: (m) => logs.push(m), ...more, nameOf: (e) => (e === MAYA ? 'Maya Patel' : null), connect: () => ({ call, close: async () => {} }) });
  return { d, sd, jira, logs, make, copy: make() };
}
const ticket = (sd, more) => sd.createTicket({ summary: 'Teams has no sound', description: 'In calls', requester: MAYA, ...more });

test('Jira copy: a new ticket, the conversation and the status all follow, and internal notes never do', async () => {
  const { sd, jira, copy } = setup();
  const old = ticket(sd); await wait(); await copy.pass(); await wait();
  const t = ticket(sd); await copy.pass();
  assert.equal(jira.issues.length, 1, `${old.id} is from before the copy was switched on`);
  const i = jira.issues[0];
  assert.equal(i.summary, `[${t.id}] Teams has no sound`); assert.match(i.description, /Customer: Maya Patel \(maya\.patel@contoso\.com\)/); assert.equal(i.type, '1');
  assert.match(sd.getTicket(t.id).comments[0].body, /as IT-1/);
  await wait(); sd.addComment(t.id, { body: 'SECRET internal thought', visibility: 'internal', author: 'help-desk-tech' });
  sd.addComment(t.id, { body: 'Please try another headset', visibility: 'public', author: 'help-desk-tech' }); sd.updateTicket(t.id, { status: 'waiting_on_user' });
  await copy.pass(); assert.equal(i.status, 'Waiting for customer');
  await wait(); sd.addComment(t.id, { body: 'That worked', visibility: 'public', author: `user:${MAYA}` }); sd.updateTicket(t.id, { status: 'resolved' }); await copy.pass();
  await wait(); sd.updateTicket(t.id, { status: 'closed' }); await copy.pass();
  assert.deepEqual([i.status, i.resolution], ['Closed', 'Done'], 'so it leaves the open lists in Jira');
  assert.deepEqual(i.comments.map((c) => c.commentBody), ['**IT Help Desk:**\n\nPlease try another headset', '**Maya Patel (customer):**\n\nThat worked']);
  assert.ok(i.comments.every((c) => c.jsmCommentType === 'publicComment'), 'shown in the customer view too');
  assert.ok(!JSON.stringify(jira.issues).includes('SECRET'));
  const n = jira.calls.length; await copy.pass(); assert.equal(jira.calls.length, n, 'nothing changed, so Jira is not called');
});

test('Jira copy: never a second request, even when the answer is lost or the team restarts', async () => {
  const { d, sd, jira, logs, copy, make } = setup();
  await copy.pass(); await wait(); const t = ticket(sd);
  jira.lose = true; await copy.pass();
  assert.equal(jira.issues.length, 1); assert.match(logs.at(-1), /connection lost/);
  await make().pass(); await make().pass();
  assert.equal(jira.issues.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'jira-copy.json'))).tickets[t.id].key, 'IT-1');
});

test('Jira copy: a problem is said once, one bad ticket does not stop the others, and it catches up', async () => {
  const { sd, jira, logs, copy } = setup();
  await copy.pass(); await wait(); ticket(sd); jira.fail = 'createJsmRequest';
  await copy.pass(); await copy.pass(); assert.equal(logs.filter((l) => /Jira is down/.test(l)).length, 1);
  jira.fail = null; ticket(sd, { summary: 'VPN' }); await copy.pass();
  assert.equal(jira.issues.length, 2); assert.ok(logs.includes('Jira is working again'));
});

test('Jira copy: off unless switched on; steps and handoffs stay here, change requests are copied', async () => {
  const off = setup({}); ticket(off.sd); assert.equal((await off.copy.pass()).skipped, true); assert.ok(!fs.existsSync(path.join(off.d, 'jira-copy.json')));
  const { sd, jira, copy } = setup(); await copy.pass(); await wait();
  for (const type of ['project', 'subtask', 'handoff', 'onboarding']) ticket(sd, { type });
  await copy.pass(); assert.equal(jira.calls.length, 0);
  ticket(sd, { type: 'change' }); await copy.pass(); assert.equal(jira.issues.length, 1, 'a change request (e.g. from senior IT) is copied');
});

// ---- requests raised in Jira ----
const REP = 'acc-sam', SAM = 'sam@customer.example';
function world(env = { VIT_JIRA_INTAKE: 'true' }) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-in-')), sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') }), logs = [];
  const jira = { issues: [], n: 10000, cid: 0, users: { [REP]: { emailAddress: SAM, displayName: 'Sam' }, me: { emailAddress: 'it@x.example', displayName: 'IT' } }, lose: null, jql: [] };
  const raise = (summary, reporter = REP, more = {}) => { const i = { id: String(++jira.n), key: `IT-${jira.n - 10000}`, summary, reporter, status: 'Waiting for support', comments: [], fields: [], ...more }; jira.issues.push(i); return i; };
  const say = (i, accountId, body, jsdPublic = true) => i.comments.push({ id: String(++jira.cid), author: { accountId, displayName: jira.users[accountId]?.displayName || accountId }, body, ...(jsdPublic ? {} : { jsdPublic: false }) }); /* like the real one: no mark when it's public */
  const to = { 891: 'In Progress', 851: 'Waiting for customer', 761: 'Resolved', 931: 'In Progress', 941: 'Closed' };
  const ways = (i) => (i.status === 'Closed' ? [] : i.status === 'Resolved' ? ['931', '941'] : ['891', '851', '761']);
  const call = async (name, a) => {
    const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify({ data }) }] }), i = jira.issues.find((x) => x.key === a.issueIdOrKey);
    if (a.issueIdOrKey && !i) return ok({ error: true, message: 'Issue does not exist or you do not have permission to see it.' });
    if (name === 'searchJiraIssuesUsingJql') {
      jira.jql.push(a.jql); let l = jira.issues; const after = a.jql.match(/id > (\d+)/);
      if (after && !l.some((x) => x.id === after[1])) return ok({ error: true, message: 'JQL validation failed: Issue does not exist or you do not have permission to see it.' }); // like the real one
      if (/statusCategory != Done/.test(a.jql)) l = l.filter((x) => !['Resolved', 'Closed'].includes(x.status));
      if (/ORDER BY id DESC/.test(a.jql)) l = l.slice(-1);
      return ok({ isLast: true, issues: l.map((x) => ({ id: x.id, key: x.key, fields: { summary: x.summary, status: { name: x.status, statusCategory: { name: ['Resolved', 'Closed'].includes(x.status) ? 'Done' : 'In Progress' } } } })) });
    }
    if (name === 'getJsmRequest') return ok({ issueKey: i.key, summary: i.summary, agentUrl: `https://j/${i.key}`, requestType: { name: 'Get IT help' }, reporter: { accountId: i.reporter, displayName: jira.users[i.reporter].displayName }, requestFields: [{ fieldId: 'description', label: 'Description', value: 'It broke' }, ...i.fields] });
    if (name === 'getJiraUser') return ok(jira.users[a.accountId]);
    if (name === 'listJiraIssueComments') return ok({ isLast: true, comments: i.comments.slice().reverse() });
    if (name === 'addOrEditJiraIssueComment') { say(i, 'me', a.commentBody, a.jsmCommentType === 'publicComment'); if (jira.lose) { jira.lose = false; throw new Error('connection lost'); } return ok({ commentId: i.comments.at(-1).id }); }
    if (name === 'listJiraIssueTransitions') return ok({ transitions: ways(i).map((id) => ({ id, to: { name: to[id] }, isAvailable: true })) });
    if (name === 'transitionJiraIssue') { assert.ok(ways(i).includes(a.transitionId)); i.status = to[a.transitionId]; return ok({}); }
    if (name === 'getJsmRequestCreationOptions') return ok({ serviceDesk: { id: '1' }, requestTypes: [{ id: '1', name: 'Get IT help' }] });
    if (name === 'createJsmRequest') { const x = raise(a.requestFieldValues.summary, 'me'); return ok({ issueKey: x.key }); }
    assert.fail(name);
  };
  const make = () => createJiraCopy({ env, dataDir: d, sd, log: (m) => logs.push(m), connect: () => ({ call, close: async () => {} }) });
  const tickets = () => sd.search({ limit: 100 }).reverse().map((t) => sd.getTicket(t.id));
  return { d, sd, jira, raise, say, logs, make, copy: make(), tickets };
}

test('from Jira: a new request becomes a ticket, and the conversation goes both ways without echoes', async () => {
  const { sd, jira, raise, say, copy, tickets, make } = world();
  raise('Old one'); await copy.pass();
  const i = raise('Printer is jammed', REP, { fields: [{ fieldId: 'customfield_1', label: 'Floor', value: { value: '2' } }, { fieldId: 'attachment', label: 'Attachment', value: [{}] }] });
  await copy.pass(); await make().pass();
  assert.equal(tickets().length, 1, 'the old one is left alone, and a restart makes no second ticket');
  const id = tickets()[0].id, t = () => sd.getTicket(id);
  assert.deepEqual([t().summary, t().requester, t().status, t().channel], ['Printer is jammed', SAM, 'new', 'jira']);
  assert.match(t().description, /It broke[\s\S]*Floor: 2[\s\S]*IT-2[\s\S]*attachments/);
  sd.addComment(id, { body: 'secret thought', visibility: 'internal', author: 'help-desk-tech' }); await wait();
  sd.addComment(id, { body: 'Please open tray 2.', visibility: 'public', author: 'help-desk-tech' }); sd.updateTicket(id, { status: 'waiting_on_user' });
  await copy.pass(); await copy.pass();
  assert.deepEqual(i.comments.map((c) => [c.body, c.jsdPublic]), [['Please open tray 2.', undefined]]); assert.equal(i.status, 'Waiting for customer');
  await wait(); say(i, REP, 'That fixed it'); await copy.pass(); await copy.pass();
  assert.equal(i.comments.length, 2, 'their own words are not sent back to them');
  const last = t().comments.at(-1); assert.deepEqual([last.author, last.body, last.visibility], [`user:${SAM}`, 'That fixed it', 'public']);
  await wait(); sd.addComment(id, { body: 'Great!', visibility: 'public', author: 'help-desk-tech' }); sd.updateTicket(id, { status: 'closed' }); await copy.pass();
  assert.equal(i.status, 'Resolved');
  await wait(); say(i, REP, 'It jammed again'); await copy.pass(); assert.equal(t().status, 'in_progress', 'a reply reopens it');
  await copy.pass(); assert.deepEqual([t().status, i.status], ['in_progress', 'In Progress']);
  await wait(); say(i, REP, 'Sorted it myself'); i.status = 'Resolved'; await copy.pass(); assert.equal(t().status, 'closed', 'they wrote and closed it in Jira');
});

test('from Jira: nothing anyone else writes counts as a person, so it can never be an approval', async () => {
  const { sd, jira, raise, say, copy, tickets } = world();
  jira.users.amir = { emailAddress: 'amir.hassan@contoso.com', displayName: 'Sam' }; // even with the same display name
  await copy.pass(); const i = raise('Figma please'); await copy.pass();
  say(i, 'amir', 'approve'); say(i, REP, 'a private one', false); await copy.pass();
  const cs = sd.getTicket(tickets()[0].id).comments;
  assert.equal(cs.length, 2); assert.ok(cs.every((c) => c.author === 'jira' && c.visibility === 'internal'));
});

test('from Jira: our own reply is never read back as theirs, even when Jira\'s answer was lost', async () => {
  const { sd, jira, raise, copy, tickets } = world();
  await copy.pass(); const i = raise('x', 'me'); await copy.pass(); // raised by the same account the team writes with
  const id = tickets()[0].id; sd.addComment(id, { body: 'Try **this** first.', visibility: 'public', author: 'help-desk-tech' });
  jira.lose = true; await copy.pass(); await copy.pass();
  assert.ok(!sd.getTicket(id).comments.some((c) => c.author.startsWith('user:')));
});

test('from Jira: closing there closes ours; no email is said plainly; the hourly limit holds the rest back', async () => {
  const { sd, jira, raise, copy, tickets, logs } = world({ VIT_JIRA_INTAKE: 'true', VIT_JIRA_INTAKE_PER_HOUR: '2' });
  jira.users.hidden = { displayName: 'Kim' }; await copy.pass();
  const a = raise('A', 'hidden'); raise('B'); raise('C'); await copy.pass(); await copy.pass();
  assert.equal(tickets().length, 2); assert.ok(logs.some((l) => /limit/.test(l)));
  assert.equal(tickets()[0].requester, 'jira:hidden'); assert.match(tickets()[0].description, /doesn't share their email/);
  a.status = 'Resolved'; await copy.pass(); assert.equal(tickets()[0].status, 'closed');
});

test('both ways on: our copy is not taken in as a new request, and comments on it arrive as notes', async () => {
  const { sd, jira, say, copy, tickets } = world({ VIT_JIRA_INTAKE: 'true', VIT_JIRA_COPY: 'true' });
  await copy.pass(); await wait(); const t = ticket(sd); await copy.pass(); await copy.pass();
  assert.equal(tickets().length, 1); assert.equal(jira.issues.length, 1);
  say(jira.issues[0], 'me', 'Ask about the dock'); await copy.pass(); await copy.pass();
  const n = sd.getTicket(t.id).comments.filter((c) => c.author === 'jira'); assert.equal(n.length, 1); assert.match(n[0].body, /Ask about the dock/); assert.equal(n[0].visibility, 'internal');
  assert.equal(jira.issues[0].comments.length, 1);
});

test('Jira copy: a project whose last step takes no resolution still gets the status', async () => {
  const { sd, jira, copy } = setup(); jira.noResolution = true;
  await copy.pass(); await wait(); const t = ticket(sd); await copy.pass(); await wait(); sd.updateTicket(t.id, { status: 'resolved' }); await copy.pass();
  assert.equal(jira.issues[0].status, 'Resolved');
});

test('Jira copy: a refusal from Jira is never taken as done', async () => {
  const { sd, jira, copy, logs } = setup(); await copy.pass(); await wait(); const t = ticket(sd); await copy.pass(); await wait();
  jira.refuse = true; sd.updateTicket(t.id, { status: 'in_progress' }); await copy.pass();
  assert.match(logs.at(-1), /rejected.*not allowed/); jira.refuse = false; await copy.pass(); assert.equal(jira.issues[0].status, 'In Progress', 'tried again');
});

test('Jira copy: demos stay out of Jira, unless that is switched on', async () => {
  const env = { VIT_JIRA_COPY: 'true' }, { sd, jira, copy } = setup(env); await copy.pass(); await wait();
  const t = sd.createTicket({ type: 'demo', summary: '[Demo] Outlook', requester: 'maya@contoso.com' }); sd.updateTicket(t.id, { status: 'closed' });
  await copy.pass(); assert.equal(jira.issues.length, 0);
  env.VIT_JIRA_DEMO = 'true'; await copy.pass(); await copy.pass();
  assert.equal(jira.issues.length, 1); assert.equal(jira.issues[0].status, 'Closed');
});

test('Jira copy: resolved here is Resolved there, closed is Closed, also in one go and for ones that stopped at Resolved', async () => {
  const { d, sd, jira, copy, make } = setup(); await copy.pass(); await wait();
  const a = ticket(sd), b = ticket(sd); await copy.pass(); const [x, y] = [a, b].map((t) => jira.issues.find((i) => i.summary.startsWith(`[${t.id}]`)));
  await wait(); sd.updateTicket(a.id, { status: 'resolved' }); sd.updateTicket(b.id, { status: 'closed' }); await copy.pass();
  assert.deepEqual([x.status, y.status, y.resolution], ['Resolved', 'Closed', 'Done']);
  await wait(); sd.updateTicket(a.id, { status: 'closed' }); await copy.pass({ quick: true }); assert.equal(x.status, 'Closed');
  // from before: closed here, left at Resolved in Jira
  const f = path.join(d, 'jira-copy.json'), s = JSON.parse(fs.readFileSync(f)); s.tickets[a.id].stage = 'done'; fs.writeFileSync(f, JSON.stringify(s)); x.status = 'Resolved';
  await make().pass(); assert.equal(x.status, 'Closed');
  const n = jira.calls.length; await make().pass(); assert.equal(jira.calls.length, n, 'and then it is left alone');
  const none = setup(); none.jira.noClosed = true; await none.copy.pass(); await wait(); const t = ticket(none.sd); await none.copy.pass(); await wait(); none.sd.updateTicket(t.id, { status: 'closed' });
  await none.copy.pass(); await none.copy.pass(); assert.equal(none.jira.issues[0].status, 'Resolved', 'a project without Closed'); assert.equal(none.jira.issues.length, 1);
});

test('Jira copy: opened again after Jira closed it for good', async () => {
  const { sd, jira, make } = setup(), slow = make({ settleMs: 60000 }), fast = make({ settleMs: 0 });
  await slow.pass(); await wait(); const t = ticket(sd); await slow.pass(); await wait(); sd.updateTicket(t.id, { status: 'closed' }); await slow.pass();
  // a "thank you" that is closed again straight away stays on the same request
  await wait(); sd.addComment(t.id, { body: 'Thank you', visibility: 'public', author: `user:${MAYA}` }); sd.updateTicket(t.id, { status: 'in_progress' }); await slow.pass();
  await wait(); sd.updateTicket(t.id, { status: 'closed' }); await slow.pass();
  assert.equal(jira.issues.length, 1); assert.match(jira.issues[0].comments.at(-1).commentBody, /Thank you/);
  // it really is broken again
  await wait(); sd.addComment(t.id, { body: 'It broke again', visibility: 'public', author: `user:${MAYA}` }); sd.updateTicket(t.id, { status: 'in_progress' }); await wait(); await fast.pass(); await fast.pass();
  assert.equal(jira.issues.length, 2); const [old, now] = jira.issues;
  assert.match(now.description, /after IT-1 was closed/); assert.equal(now.status, 'In Progress'); assert.equal(now.comments.length, 1); assert.match(now.comments[0].commentBody, /It broke again/);
  assert.match(old.comments.at(-1).commentBody, /continues in IT-2/); assert.equal(old.comments.at(-1).jsmCommentType, 'internalNote');
  await wait(); sd.updateTicket(t.id, { status: 'closed' }); await fast.pass(); assert.deepEqual([old.status, now.status], ['Closed', 'Closed']);
});

test('from Jira: deleting requests there never stops new ones or replies from coming in', async () => {
  const { jira, raise, say, copy, tickets, logs } = world();
  raise('Old'); const newest = raise('Newest when it was switched on'); await copy.pass();
  jira.issues.splice(jira.issues.indexOf(newest), 1);
  const i = raise('Printer is jammed'); const r = await copy.pass();
  assert.equal(r.error, null, logs.join()); assert.deepEqual(tickets().map((t) => t.summary), ['Printer is jammed'], 'and not the old one');
  await wait(); say(i, REP, 'Any news?'); await copy.pass(); assert.equal(tickets()[0].comments.at(-1).body, 'Any news?');
});

test('Jira copy: a request deleted in Jira is let go, once, but not when we only lost access', async () => {
  const { sd, jira, copy, logs } = setup(); await copy.pass(); await wait(); const a = ticket(sd); await copy.pass(); await wait();
  jira.issues.length = 0; sd.addComment(a.id, { body: 'Hello', visibility: 'public', author: 'help-desk-tech' });
  jira.fail = 'getJsmRequestCreationOptions'; assert.match((await copy.pass()).error, /does not exist/, 'no access to the project: keep trying'); jira.fail = null;
  assert.equal((await copy.pass()).error, null); assert.match(sd.getTicket(a.id).comments.at(-1).body, /IT-1 was deleted in Jira/);
  const n = sd.getTicket(a.id).comments.length; await copy.pass(); await copy.pass();
  assert.equal(sd.getTicket(a.id).comments.length, n); assert.equal(jira.issues.length, 0, 'and not made again');
  assert.equal(logs.filter((l) => /was deleted in Jira/.test(l)).length, 1);
});
