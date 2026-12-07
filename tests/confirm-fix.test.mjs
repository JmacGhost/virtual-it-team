import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { findTicketWork } from '../mcp/servicedesk/conversation.mjs';
import { reviewDue } from '../mcp/servicedesk/supervision.mjs';

const agent = (n) => fs.readFileSync(new URL(`../claude-config/dot-claude/agents/${n}.md`, import.meta.url), 'utf8');

test('a person confirms the fix: triage and the tech wait for the answer instead of resolving', () => {
  const howTo = agent('help-desk-triage').split('\n').find((l) => l.includes('Simple how-to with a KB answer'));
  assert.match(howTo, /set status `waiting_on_user`/);
  assert.doesNotMatch(howTo, /set status `resolved`/);
  assert.match(agent('help-desk-tech'), /asks the person to confirm it's working/);
});

test('a person confirms the fix: their reply wakes the tech, and silence reaches the Lead after 3 working days', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-confirm-'));
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const t = sd.createTicket({ summary: 'No sound in Teams', requester: 'a@contoso.com' });
  sd.addComment(t.id, { body: 'Try these steps. Did it work?', visibility: 'public', author: 'help-desk-triage' });
  sd.updateTicket(t.id, { status: 'waiting_on_user', assignee: 'help-desk-tech' });
  const state = { tickets: [t.id], replies: {} };
  assert.deepEqual(await findTicketWork(sd, state), [], 'nothing to do while waiting');
  const now = Date.now();
  const due = (days) => reviewDue(sd.search({ limit: 10 }), { reviewedAt: now + 1000, fullAt: now + days * 86400e3, now: now + days * 86400e3 }).tickets.length;
  assert.equal(due(1), 0);
  assert.equal(due(6), 1, 'left without an answer');
  sd.addComment(t.id, { body: 'Yes, that fixed it', visibility: 'public', author: 'user:a@contoso.com' });
  const [job] = await findTicketWork(sd, state);
  assert.equal(job.kind, 'reply'); assert.equal(job.agent, 'help-desk-tech');
});
