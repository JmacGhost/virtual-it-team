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

  assert.deepEqual(await gw.workflowFor('maya@contoso.com'), { ticket: null });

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
