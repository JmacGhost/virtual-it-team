import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSandbox, WIPED } from '../office/sandbox.mjs';

const DAY = 864e5;
const tmp = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-sandbox-'));
  const d = path.join(root, 'data');
  fs.mkdirSync(path.join(d, 'chat'), { recursive: true });
  for (const f of ['tickets.json', 'ai-usage.json', 'devices.json', 'office-cleared.json', 'listener-state.json', 'jira-copy.json', 'chat/messages.json'])
    fs.writeFileSync(path.join(d, f), '{"x":1}');
  for (const f of ['sso.json', 'session-secret', 'settings-state.json', 'setup.json']) fs.writeFileSync(path.join(d, f), 'keep');
  fs.writeFileSync(path.join(root, '.env'), 'VIT_ADMIN_USER=admin\n');
  return root;
};

test('sandbox: off unless VIT_SANDBOX_DAYS is set, and wiping refuses then', () => {
  const root = tmp();
  const sb = createSandbox({ root, env: {}, seed: () => {} });
  assert.equal(sb.info(), null);
  assert.throws(() => sb.wipe(), /Not a sandbox/);
  assert.equal(sb.start(), null);
  assert.ok(fs.existsSync(path.join(root, 'data/tickets.json')), 'nothing touched');
});

test('sandbox: the clock starts on first run, and a wipe clears the work but keeps sign-ins and Settings', () => {
  const root = tmp();
  let t = Date.parse('2026-12-14T12:00:00Z'), seeded = 0;
  const sb = createSandbox({ root, env: { VIT_SANDBOX_DAYS: '10' }, now: () => t, seed: () => { seeded++; } });
  const first = sb.info();
  assert.equal(first.days, 10);
  assert.equal(first.next_wipe, new Date(t + 10 * DAY).toISOString());
  assert.equal(sb.due(), false);

  t += 10 * DAY + 1;
  assert.equal(sb.due(), true);
  const after = sb.wipe('test');
  assert.equal(seeded, 1, 'the demo company is seeded again');
  for (const rel of ['tickets.json', 'ai-usage.json', 'devices.json', 'office-cleared.json', 'listener-state.json', 'jira-copy.json', 'chat'])
    assert.equal(fs.existsSync(path.join(root, 'data', rel)), false, `${rel} wiped`);
  for (const rel of ['data/sso.json', 'data/session-secret', 'data/settings-state.json', 'data/setup.json', '.env'])
    assert.ok(fs.existsSync(path.join(root, rel)), `${rel} kept`);
  assert.equal(after.wipes, 1);
  assert.equal(after.last_wipe, new Date(t).toISOString());
  assert.equal(after.next_wipe, new Date(t + 10 * DAY).toISOString());
  assert.equal(sb.due(), false);
  assert.ok(WIPED.includes('tickets.json') && !WIPED.includes('sso.json'));
});

test('sandbox: start() wipes when a wipe is due and tells the office', () => {
  const root = tmp();
  let t = Date.parse('2026-12-14T12:00:00Z'), wiped = 0;
  const sb = createSandbox({ root, env: { VIT_SANDBOX_DAYS: '1' }, now: () => t, seed: () => {} });
  sb.info();
  t += 2 * DAY;
  const timer = sb.start({ onWiped: () => { wiped++; }, every: 3600e3 });
  clearInterval(timer);
  assert.equal(wiped, 1);
  assert.equal(fs.existsSync(path.join(root, 'data/tickets.json')), false);
});
