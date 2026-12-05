import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDeviceStore } from '../mcp/devices/store.mjs';
import { installer } from '../office/devices.mjs';
import { grants } from '../scripts/access-levels.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'enrol-token-1234567890';

function fixture(t0 = Date.parse('2026-12-05T10:00:00Z')) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-devices-'));
  fs.mkdirSync(path.join(dir, 'config'));
  fs.copyFileSync(path.join(repo, 'config/device-fixes.json'), path.join(dir, 'config/device-fixes.json'));
  const logs = [];
  let now = t0;
  const store = createDeviceStore({ dataDir: path.join(dir, 'data'), configDir: path.join(dir, 'config'), env: { VIT_DEVICE_ENROL_TOKEN: TOKEN }, log: (ticket, body) => logs.push({ ticket, body }), now: () => now });
  return { store, logs, tick: (ms) => { now += ms; } };
}

test('a device enrols only with the MDM token, and then only with its own key', () => {
  const { store } = fixture();
  assert.throws(() => store.enrol({ token: 'wrong', name: 'MAC-1', user: 'a@co.com', platform: 'mac' }), /Wrong enrolment token/);
  const { id, key } = store.enrol({ token: TOKEN, name: 'MAC-1', user: 'A@co.com', platform: 'mac' });
  assert.throws(() => store.poll(id, 'not-the-key'), /Unknown device/);
  assert.deepEqual(store.poll(id, key), { job: null });
  const [d] = store.list({ user: 'a@co.com' });
  assert.equal(d.name, 'MAC-1');
  store.poll(id, key, { user: 'a.person@co.com' }); // the sign-in changed: the device follows it
  assert.equal(store.list({ user: 'a.person@co.com' }).length, 1);
  assert.equal(d.key_hash, undefined, 'the key hash is never listed');
});

test('enrolment is off without a long enough token', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-devices-'));
  const store = createDeviceStore({ dataDir: dir, configDir: path.join(repo, 'config'), env: { VIT_DEVICE_ENROL_TOKEN: 'short' } });
  assert.throws(() => store.enrol({ token: 'short', platform: 'mac' }), /enrolment is off/);
});

test('an agent queues an approved fix; the device gets only its id, asks, and the result lands on the ticket', () => {
  const { store, logs } = fixture();
  const { id, key } = store.enrol({ token: TOKEN, name: 'PC-7', user: 'b@co.com', platform: 'windows' });
  const q = store.runFix({ device: id, fix: 'excel-clear-cache', ticket: 'IT-12', reason: 'Excel file will not open', by: 'help-desk-tech' });
  assert.equal(q.status, 'queued');
  assert.match(logs[0].body, /help-desk-tech asked to run "Clear the Excel and Office file cache" on PC-7/);
  const { job } = store.poll(id, key);
  assert.deepEqual(Object.keys(job).sort(), ['fix', 'id', 'name', 'reason', 'ticket', 'what']);
  assert.equal(job.fix, 'excel-clear-cache');
  assert.equal(store.job(q.job).status, 'sent');
  store.result(id, key, { job: job.id, status: 'done', output: 'Moved cache to backup' });
  assert.equal(store.job(q.job).status, 'done');
  assert.equal(logs[1].ticket, 'IT-12');
  assert.match(logs[1].body, /done\.\n\nOutput:\nMoved cache to backup/);
  assert.throws(() => store.result(id, key, { job: job.id, status: 'done' }), /No such job/, 'a job reports once');
});

test('a person saying no is logged and nothing runs', () => {
  const { store, logs } = fixture();
  const { id, key } = store.enrol({ token: TOKEN, name: 'MAC-2', platform: 'mac' });
  store.runFix({ device: id, fix: 'teams-reset', ticket: 'IT-3' });
  const { job } = store.poll(id, key);
  store.result(id, key, { job: job.id, status: 'declined' });
  assert.match(logs.at(-1).body, /the person said no, so nothing was run/);
});

test('only approved, switched-on fixes for that platform, one at a time, always with a ticket', () => {
  const { store } = fixture();
  const { id } = store.enrol({ token: TOKEN, name: 'MAC-3', platform: 'mac' });
  assert.throws(() => store.runFix({ device: id, fix: 'rm -rf /', ticket: 'IT-1' }), /No approved fix/);
  assert.throws(() => store.runFix({ device: id, fix: 'office-quick-repair', ticket: 'IT-1' }), /isn't available on mac/);
  assert.throws(() => store.runFix({ device: id, fix: 'teams-reset' }), /A ticket is needed/);
  store.setFixEnabled('teams-reset', false);
  assert.throws(() => store.runFix({ device: id, fix: 'teams-reset', ticket: 'IT-1' }), /switched off/);
  store.runFix({ device: id, fix: 'collect-diagnostics', ticket: 'IT-1' });
  assert.throws(() => store.runFix({ device: id, fix: 'excel-clear-cache', ticket: 'IT-1' }), /already has a fix waiting/);
});

test('jobs nobody answers expire and say so on the ticket', () => {
  const { store, logs, tick } = fixture();
  const { id, key } = store.enrol({ token: TOKEN, name: 'MAC-4', platform: 'mac' });
  const q = store.runFix({ device: id, fix: 'collect-diagnostics', ticket: 'IT-9' });
  store.poll(id, key);
  tick(16 * 60e3);
  assert.equal(store.job(q.job).status, 'expired');
  assert.match(logs.at(-1).body, /no answer to the pop-up/);
});

test('installers carry the office address and the helper, and the helper has no free command line', () => {
  for (const kind of ['sh', 'ps1']) {
    const s = installer(kind, 'https://it.example.com');
    assert.ok(s.includes('https://it.example.com') && !s.includes('__VIT_URL__') && !s.includes('__HELPER__'));
    for (const fix of Object.keys(JSON.parse(fs.readFileSync(path.join(repo, 'config/device-fixes.json'), 'utf8')).fixes)) {
      const platforms = JSON.parse(fs.readFileSync(path.join(repo, 'config/device-fixes.json'), 'utf8')).fixes[fix].platforms;
      if (platforms.includes(kind === 'sh' ? 'mac' : 'windows')) assert.ok(s.includes(kind === 'sh' ? `${fix})` : `'${fix}'`), `${kind} helper knows ${fix}`);
    }
    assert.doesNotMatch(s, /\beval\b|Invoke-Expression \$|iex \$Job|bash -c "\$/);
  }
});

test('the devices server is in Access: viewers read, editors can run fixes', () => {
  const extras = JSON.parse(fs.readFileSync(path.join(repo, 'config/extra-mcp-servers.json'), 'utf8')).servers;
  const g = grants({ devices: { ...extras.devices, enabled: true } }); // shipped off; switched on in Settings > Tools
  assert.ok(g['help-desk-tech'].includes('mcp__devices__devices_run_fix'));
  assert.ok(g['help-desk-triage'].includes('mcp__devices__devices_list'));
  assert.ok(!g['help-desk-triage'].includes('mcp__devices__devices_run_fix'));
});
