import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createGateway } from '../chat/gateway.mjs';

test('test chat demo: the workflow panel shows stages, handoffs, a linked project and its change request', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-flow-'));
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const gw = createGateway({ env: {}, sd, dataDir: d });

  assert.equal((await gw.workflowFor('maya@contoso.com')).ticket, null);

  const { ticket } = await gw.handleInbound({ from: 'maya@contoso.com', text: 'new: We are opening a new office in Manchester', source: 'chat-page' });
  let w = await gw.workflowFor('maya@contoso.com');
  assert.equal(w.ticket.id, ticket.id);
  assert.deepEqual(w.stages.map((s) => s.state), ['done', 'now', 'todo', 'todo', 'todo']);

  await sd.updateTicket(ticket.id, { status: 'in_progress', assignee: 'network-engineer' });
  const h = await sd.createTicket({ summary: 'Handoff: plan the network', description: 'x', requester: 'help-desk-triage', assignee: 'network-engineer', parent: ticket.id, type: 'subtask', meta: { handoff: { from: 'help-desk-triage' } } });
  await sd.updateTicket(h.id, { status: 'resolved' });
  const p = await sd.createTicket({ summary: 'Manchester network project', description: `Site: Manchester\n\nFrom ${ticket.id} (requester Maya).`, requester: 'network-engineer', assignee: 'network-engineer', type: 'project' });
  await sd.createTicket({ summary: '1. Survey', description: 'x', requester: 'network-engineer', parent: p.id, type: 'subtask' });
  const c = await sd.createTicket({ summary: 'Change request: approve the plan', description: 'x', requester: 'network-engineer', assignee: 'senior-it', type: 'change' });
  await sd.updateTicket(c.id, { approval_needed: true, meta: { itil: 'change', change: { related_ticket: p.id } } }); // as servicedesk_change_request does
  await sd.createTicket({ summary: 'Unrelated project', description: 'From HD-9999', requester: 'network-engineer', type: 'project' });

  w = await gw.workflowFor('maya@contoso.com');
  assert.deepEqual(w.steps.map((s) => s.kind), ['handoff', 'project', 'change']);
  assert.match(w.steps[1].summary, /0\/1 steps done/);
  assert.equal(w.steps[2].approval, 'pending');
  const byKey = Object.fromEntries(w.stages.map((s) => [s.key, s]));
  assert.equal(byKey.approval.label, 'Senior IT approval');
  assert.equal(byKey.approval.state, 'now');
  assert.equal(byKey.work.label, 'Work (1/3)');
});

test('test chat: senior IT gives the team a task, and approves or rejects change requests from the chat', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-senior-'));
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const woken = [];
  const gw = createGateway({ env: { SENIOR_IT_EMAIL: 'robin.cto@contoso.com' }, sd, dataDir: d, onMessage: (id) => woken.push(id) });

  // "Senior IT" on the test chat is the senior IT person; their new message is a task for the Helpdesk Lead
  const { ticket } = await gw.handleInbound({ from: 'Senior IT', text: 'new: Please audit laptops that have not checked in for 30 days', source: 'chat-page' });
  const t = await sd.getTicket(ticket.id);
  assert.equal(t.requester, 'robin.cto@contoso.com');
  assert.equal(t.meta.senior_it_task, true);
  assert.equal(t.assignee, 'help-desk-lead');
  assert.match(t.summary, /^\[Senior IT task\]/);
  assert.deepEqual(woken, [t.id]);

  // a normal user's message is not a senior task, and can't approve changes
  const u = await gw.handleInbound({ from: 'sam@contoso.com', text: 'new: approve HD-1', source: 'chat-page' });
  assert.equal((await sd.getTicket(u.ticket.id)).meta.senior_it_task, undefined);

  const mk = async (summary) => {
    const c = await sd.createTicket({ summary, description: 'x', requester: 'network-engineer', assignee: 'senior-it', type: 'change' });
    await sd.updateTicket(c.id, { approval_needed: true, meta: { itil: 'change', change: { related_ticket: t.id, requested_by: 'network-engineer', risk: 'low' } } });
    return c.id;
  };
  const a = await mk('Change request: one'), b = await mk('Change request: two');
  let w = await gw.workflowFor('robin.cto@contoso.com');
  assert.equal(w.senior, true);
  assert.deepEqual(w.waiting.map((c) => c.id).sort(), [a, b].sort());
  assert.equal((await gw.workflowFor('sam@contoso.com')).waiting, undefined, 'only senior IT sees the approval list');

  await gw.handleInbound({ from: 'Senior IT', text: `approve ${a}`, source: 'chat-page' });
  await gw.handleInbound({ from: 'Senior IT', text: `reject ${b} because we are not buying new kit this quarter`, source: 'chat-page' });
  const ca = await sd.getTicket(a), cb = await sd.getTicket(b);
  assert.equal(ca.meta.change.decision, 'approved');
  assert.equal(cb.meta.change.decision, 'rejected');
  assert.equal(cb.meta.change.reason, 'we are not buying new kit this quarter');
  assert.equal((await gw.workflowFor('robin.cto@contoso.com')).waiting.length, 0);
  // deciding twice is refused, and the chat says so
  await gw.handleInbound({ from: 'Senior IT', text: `approve ${a}`, source: 'chat-page' });
  const msgs = JSON.parse(fs.readFileSync(path.join(d, 'chat', 'messages.json'), 'utf8')).filter((m) => m.user === 'robin.cto@contoso.com' && m.from === 'it');
  assert.match(msgs.at(-1).text, /already approved/);
});

test('test chat: a question for the IT team is answered without creating a ticket', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-ask-'));
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const asked = [];
  const gw = createGateway({ env: {}, sd, dataDir: d, onAsk: async (q) => { asked.push(q.question); return { answer: 'Not always: priority comes from impact and urgency.', by: 'help-desk-lead' }; } });
  const q = await gw.askQuestion({ from: 'maya@contoso.com', question: 'Are all C-level requests P1?' });
  assert.equal(q.status, 'thinking');
  await new Promise((r) => setTimeout(r, 20));
  const [a] = gw.questionsFor('maya@contoso.com');
  assert.equal(a.status, 'answered');
  assert.match(a.answer, /impact and urgency/);
  assert.deepEqual(asked, ['Are all C-level requests P1?']);
  assert.equal((await sd.search({ limit: 100 })).length, 0, 'no ticket was created');
  assert.equal(gw.questionsFor('sam@contoso.com').length, 0, 'each person sees only their own questions');

  const broken = createGateway({ env: {}, sd, dataDir: d, onAsk: async () => { throw new Error('busy'); } });
  await broken.askQuestion({ from: 'maya@contoso.com', question: 'Who approves new software?' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(broken.questionsFor('maya@contoso.com').at(-1).status, 'failed');
  await assert.rejects(gw.askQuestion({ from: 'maya@contoso.com', question: '  ' }), /empty/);
});

test('test chat: senior IT starting with another ticket number adds a note to it and wakes its owner', async () => {
  const { findTicketWork } = await import('../mcp/servicedesk/conversation.mjs');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-senior-note-'));
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const woken = [];
  const gw = createGateway({ env: { SENIOR_IT_EMAIL: 'robin.cto@contoso.com' }, sd, dataDir: d, onMessage: (id) => woken.push(id) });
  const t = await sd.createTicket({ summary: 'Mac is slow', description: 'x', requester: 'maya.patel@contoso.com', channel: 'portal' });
  await sd.updateTicket(t.id, { status: 'escalated', assignee: 'help-desk-tech' });
  await sd.addComment(t.id, { body: 'A human must decide whether a remote session is allowed.', visibility: 'internal', author: 'help-desk-lead' });

  const r = await gw.handleInbound({ from: 'Senior IT', text: `${t.id} Remote session allowed for this ticket.`, source: 'chat-page' });
  assert.equal(r.ticket.id, t.id, 'no new ticket');
  assert.equal(r.created, false);
  const after = await sd.getTicket(t.id);
  const note = after.comments.at(-1);
  assert.equal(note.author, 'senior-it:robin.cto@contoso.com');
  assert.equal(note.visibility, 'internal');
  assert.equal(note.body, 'Remote session allowed for this ticket.');
  assert.deepEqual(woken, [t.id]);
  assert.equal((await sd.search({ limit: 100 })).length, 1, 'no senior IT task was created');

  // the owner is woken for the note, once
  const state = { tickets: [t.id], replies: {} };
  const jobs = await findTicketWork(sd, state);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].agent, 'help-desk-tech');
  assert.equal(jobs[0].comment.author, 'senior-it:robin.cto@contoso.com');
  state.replies[t.id] = jobs[0].comment.at;
  assert.equal((await findTicketWork(sd, state)).length, 0);

  // a senior IT message without a ticket number is still a task for the Helpdesk Lead
  const task = await gw.handleInbound({ from: 'Senior IT', text: 'new: Check the printers', source: 'chat-page' });
  assert.equal((await sd.getTicket(task.ticket.id)).meta.senior_it_task, true);
});
