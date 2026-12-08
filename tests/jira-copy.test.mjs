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
  const to = { 891: 'In Progress', 851: 'Waiting for customer', 921: 'Escalated', 761: 'Resolved' };
  const call = async (name, a) => {
    jira.calls.push(name); if (jira.fail === name) throw new Error('Jira is down');
    const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify({ data }) }] }), i = jira.issues.find((x) => x.key === a.issueIdOrKey);
    if (name === 'getJsmRequestCreationOptions') return ok({ serviceDesk: { id: '1' }, requestTypes: [{ id: '4', name: 'Onboard new employees' }, { id: '1', name: 'Get IT help' }] });
    if (name === 'createJsmRequest') { const x = { key: `IT-${jira.issues.length + 1}`, type: a.requestTypeId, ...a.requestFieldValues, comments: [], status: 'Waiting for support' }; jira.issues.push(x); if (jira.lose) { jira.lose = false; throw new Error('connection lost'); } return ok({ issueKey: x.key, agentUrl: `https://j/${x.key}` }); }
    if (name === 'searchJiraIssuesUsingJql') return ok({ issues: jira.issues.map((x) => ({ key: x.key, fields: { summary: x.summary } })) });
    if (name === 'addOrEditJiraIssueComment') { i.comments.push(a); return ok({}); }
    if (name === 'listJiraIssueTransitions') return ok({ transitions: Object.entries(to).map(([id, n]) => ({ id, to: { name: n }, isAvailable: true })) });
    if (name === 'transitionJiraIssue') { i.status = to[a.transitionId]; return ok({}); }
    assert.fail(name);
  };
  const make = () => createJiraCopy({ env, dataDir: d, sd, log: (m) => logs.push(m), connect: () => ({ call, close: async () => {} }) });
  return { d, sd, jira, logs, make, copy: make() };
}
const ticket = (sd, more) => sd.createTicket({ summary: 'Teams has no sound', description: 'In calls', requester: MAYA, ...more });

test('Jira copy: a new ticket, the conversation and the status all follow, and internal notes never do', async () => {
  const { sd, jira, copy } = setup();
  const old = ticket(sd); await wait(); await copy.pass(); await wait();
  const t = ticket(sd); await copy.pass();
  assert.equal(jira.issues.length, 1, `${old.id} is from before the copy was switched on`);
  const i = jira.issues[0];
  assert.equal(i.summary, `[${t.id}] Teams has no sound`); assert.match(i.description, /maya\.patel@contoso\.com/); assert.equal(i.type, '1');
  assert.match(sd.getTicket(t.id).comments[0].body, /as IT-1/);
  await wait(); sd.addComment(t.id, { body: 'SECRET internal thought', visibility: 'internal', author: 'help-desk-tech' });
  sd.addComment(t.id, { body: 'Please try another headset', visibility: 'public', author: 'help-desk-tech' }); sd.updateTicket(t.id, { status: 'waiting_on_user' });
  await copy.pass(); assert.equal(i.status, 'Waiting for customer');
  await wait(); sd.addComment(t.id, { body: 'That worked', visibility: 'public', author: `user:${MAYA}` }); sd.updateTicket(t.id, { status: 'resolved' }); await copy.pass();
  await wait(); sd.updateTicket(t.id, { status: 'closed' }); await copy.pass();
  assert.equal(i.status, 'Resolved');
  assert.deepEqual(i.comments.map((c) => c.commentBody), ['IT replied:\n\nPlease try another headset', `${MAYA} wrote:\n\nThat worked`]);
  assert.ok(i.comments.every((c) => c.jsmCommentType === 'internalNote'), 'always private notes');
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
  assert.equal(jira.issues.length, 2); assert.ok(logs.includes('Jira copy is working again'));
});

test('Jira copy: off unless switched on; changes, steps and handoffs stay here', async () => {
  const off = setup({}); ticket(off.sd); assert.equal((await off.copy.pass()).skipped, true); assert.ok(!fs.existsSync(path.join(off.d, 'jira-copy.json')));
  const { sd, jira, copy } = setup(); await copy.pass(); await wait();
  for (const type of ['change', 'project', 'subtask', 'handoff', 'onboarding']) ticket(sd, { type });
  await copy.pass(); assert.equal(jira.calls.length, 0);
});
