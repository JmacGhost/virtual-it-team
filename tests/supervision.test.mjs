import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { reviewDue, staleAt } from '../mcp/servicedesk/supervision.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = (s) => Date.parse(s);
const ticket = (id, status, updated, extra = {}) => ({ id, status, type: 'ticket', parent: null, updated_at: new Date(at(updated)).toISOString(), ...extra });
const ids = (r) => r.tickets.map((t) => t.id);

test('review: only tickets that changed since the last one finished', () => {
  const now = at('2026-12-09T12:00Z'), reviewedAt = at('2026-12-09T11:30Z');
  const all = [ticket('A', 'escalated', '2026-12-09T11:45Z'), ticket('B', 'escalated', '2026-12-09T11:29Z'),
    ticket('C', 'closed', '2026-12-09T11:50Z'), ticket('D', 'new', '2026-12-09T11:50Z', { type: 'change' }), ticket('E', 'new', '2026-12-09T11:50Z', { parent: 'A' })];
  const r = reviewDue(all, { reviewedAt, fullAt: reviewedAt, now });
  assert.equal(r.full, false);
  assert.deepEqual(ids(r), ['A']);
});

test('review: a ticket left too long is raised once, then left to the daily full review', () => {
  const all = [ticket('A', 'in_progress', '2026-12-09T08:00Z'), ticket('B', 'triaged', '2026-12-09T08:00Z')];
  const due = (reviewed, now) => ids(reviewDue(all, { reviewedAt: at(reviewed), fullAt: at('2026-12-09T08:05Z'), now: at(now) }));
  assert.deepEqual(due('2026-12-09T08:05Z', '2026-12-09T08:25Z'), []);
  assert.deepEqual(due('2026-12-09T08:05Z', '2026-12-09T08:35Z'), ['B']);
  assert.deepEqual(due('2026-12-09T11:50Z', '2026-12-09T12:01Z'), ['A'], 'a review just before the limit does not hide it');
  assert.deepEqual(due('2026-12-09T12:05Z', '2026-12-09T13:00Z'), []);
  assert.deepEqual(ids(reviewDue(all, { startedAt: at('2026-12-09T11:58Z'), reviewedAt: at('2026-12-09T12:02Z'), fullAt: at('2026-12-09T08:05Z'), now: at('2026-12-09T12:30Z') })), ['A'], 'reached its limit during a review');
});

test('review: waiting on the user counts working days', () => {
  assert.equal(staleAt('waiting_on_user', at('2026-12-07T10:00Z')), at('2026-12-10T10:00Z')); // Mon -> Thu
  assert.equal(staleAt('waiting_on_user', at('2026-12-04T10:00Z')), at('2026-12-09T10:00Z')); // Fri -> Wed
});

test('review: everything the first time and once a day, unless the daily one is off', () => {
  const all = [ticket('A', 'escalated', '2026-12-01T08:00Z')];
  const now = at('2026-12-09T12:00Z'), reviewedAt = now - 60000, fullAt = now - 25 * 3600e3;
  assert.deepEqual(reviewDue(all, { now }), { full: true, tickets: all });
  assert.equal(reviewDue(all, { now, reviewedAt, fullAt }).full, true);
  assert.deepEqual(ids(reviewDue(all, { now, reviewedAt, fullAt, fullEveryMs: 0 })), []);
});

test('listener: the Lead\'s own notes do not start another review, a change does, and a failed review is retried', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-review-'));
  fs.mkdirSync(path.join(d, 'hr'));
  fs.writeFileSync(path.join(d, 'hr/people.json'), '[]');
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const a = sd.createTicket({ summary: 'A', requester: 'a@contoso.com' }), b = sd.createTicket({ summary: 'B', requester: 'b@contoso.com' });
  for (const t of [a, b]) sd.updateTicket(t.id, { status: 'escalated' });
  const calls = path.join(d, 'calls.txt'), bin = path.join(d, 'claude.mjs');
  // stands in for the Lead: records the prompt, writes a note on ticket A, exits with FAKE_EXIT
  fs.writeFileSync(bin, `#!${process.execPath}
import fs from 'node:fs';
import { createLocalBackend } from ${JSON.stringify(path.join(root, 'mcp/servicedesk/backends/local.mjs'))};
fs.appendFileSync(${JSON.stringify(calls)}, process.argv.join(' ') + '\\n');
createLocalBackend({ dataDir: ${JSON.stringify(d)}, kbDir: ${JSON.stringify(path.join(d, 'kb'))} }).addComment('${a.id}', { body: 'checked', author: 'help-desk-lead' });
process.exit(Number(process.env.FAKE_EXIT || 0));
`, { mode: 0o755 });
  const off = Object.fromEntries(['ASSET_REVIEW', 'ENDPOINT_REVIEW', 'NETWORK_REVIEW', 'SECURITY_BRIEFING', 'SECURITY_REVIEW', 'PROBLEM_REVIEW'].map((k) => [`VIT_${k}_EVERY_HOURS`, '0']));
  const run = (env = {}) => {
    fs.rmSync(calls, { force: true });
    const r = spawnSync(process.execPath, [path.join(root, 'scripts/ticket-listener.mjs'), '--once'], { encoding: 'utf8', timeout: 30000,
      env: { PATH: process.env.PATH, HOME: d, SERVICEDESK_DATA_DIR: d, CLAUDE_BIN: bin, OFFICE_URL: 'http://127.0.0.1:9', VIT_SUPERVISE_EVERY_MIN: '0.00001', ...off, ...env } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '';
  };
  assert.match(run({ FAKE_EXIT: '1' }), /full review: check all 2/);
  assert.match(run(), /full review: check all 2/, 'the failed one is tried again');
  assert.equal(run(), '', 'nothing changed but the Lead\'s own note');
  sd.addComment(b.id, { body: 'update', author: 'help-desk-tech' });
  const next = run();
  assert.match(next, new RegExp(`Check only these tickets[^:]*: ${b.id}\\.`));
  assert.equal(run(), '');
});
