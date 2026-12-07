import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createWorkflowEngine } from '../mcp/servicedesk/workflow.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const joiner = { key: 'HR-1', name: 'Sam Patel', status: 'hired', start_date: '2030-01-07', manager_email: 'boss@contoso.com' };

function desk(people = []) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-listen-'));
  fs.mkdirSync(path.join(d, 'hr'));
  fs.writeFileSync(path.join(d, 'hr/people.json'), JSON.stringify(people));
  // HR people already seen, so only the regular pass can start the coordinator
  fs.writeFileSync(path.join(d, 'listener-state.json'), JSON.stringify({ people: people.map((p) => `${p.key}:${p.status}`) }));
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  return { d, sd, wf: createWorkflowEngine(sd, path.join(root, 'config')) };
}

// One listener check with a stand-in for claude that records how it was called, then runs `body`.
function listen(d, { body = '', env = {} } = {}) {
  const calls = path.join(d, 'calls.txt');
  const bin = path.join(d, 'claude.sh');
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${calls}"\n${body}\n`, { mode: 0o755 });
  const off = Object.fromEntries(['ASSET_REVIEW', 'ENDPOINT_REVIEW', 'NETWORK_REVIEW', 'SECURITY_BRIEFING', 'SECURITY_REVIEW', 'PROBLEM_REVIEW'].map((k) => [`VIT_${k}_EVERY_HOURS`, '0']));
  const r = spawnSync(process.execPath, [path.join(root, 'scripts/ticket-listener.mjs'), '--once'], {
    encoding: 'utf8', timeout: 40000,
    env: { PATH: process.env.PATH, HOME: d, SERVICEDESK_DATA_DIR: d, CLAUDE_BIN: bin, OFFICE_URL: 'http://127.0.0.1:9', VIT_SUPERVISE_EVERY_MIN: '0', ...off, ...env },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return { out: r.stdout, calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '' };
}

test('workflow pass: needed only while a joiner or leaver has something outstanding', async () => {
  const { sd, wf } = desk();
  assert.equal(await wf.needsPass([]), false, 'nobody in HR');
  assert.equal(await wf.needsPass([joiner]), true, 'a joiner with no workflow yet');
  const w = await wf.start({ person: joiner });
  assert.equal(await wf.needsPass([joiner]), true, 'a step is ready');
  await wf.waitStep(w.current_step.id, { reason: 'waiting on HR' });
  assert.equal(await wf.needsPass([joiner]), true, 'a waiting step is re-checked');
  await wf.blockStep(w.current_step.id, { reason: 'no address' });
  assert.equal(await wf.needsPass([joiner]), false, 'blocked on a human');
  await sd.updateTicket(w.current_step.id, { status: 'in_progress' });
  assert.equal(await wf.needsPass([joiner]), true, 'a human unblocked it');
  for (const s of w.steps) await sd.updateTicket(s.id, { status: 'resolved' });
  await sd.updateTicket(w.ticket.id, { status: 'closed' });
  assert.equal(await wf.needsPass([joiner]), false, 'finished');
  assert.equal(await wf.needsPass([{ ...joiner, status: 'leaving' }]), true, 'the same person leaving later is new work');
});

test('workflow pass: one blocked step in a parallel group does not hold up the other', async () => {
  const { sd, wf } = desk();
  const leaver = { ...joiner, status: 'leaving', last_day: '2030-02-01' };
  const w = await wf.start({ workflow: 'offboarding', person: leaver });
  await sd.updateTicket(w.current_step.id, { status: 'resolved' });
  const [a, b] = (await wf.status(w.ticket.id)).current_steps;
  await wf.blockStep(a.id, { reason: 'needs a human' });
  assert.equal(await wf.needsPass([leaver]), true);
  await wf.blockStep(b.id, { reason: 'needs a human' });
  assert.equal(await wf.needsPass([leaver]), false);
});

test('listener: no agent starts when there is nothing to do, and one does when there is', () => {
  const quiet = listen(desk().d);
  assert.equal(quiet.calls, '');
  assert.match(quiet.out, /done: 0 job/);
  const busy = listen(desk([joiner]).d);
  assert.match(busy.calls, /--agent onboarding-coordinator/);
  assert.doesNotMatch(busy.calls, /max-budget-usd/, 'no spending limit unless one is set');
});

test('listener: a new joiner in HR still starts straight away', () => {
  const { d } = desk([joiner]);
  fs.writeFileSync(path.join(d, 'listener-state.json'), JSON.stringify({ lastWorkflowRun: Date.now() }));
  assert.match(listen(d).out, /starting onboarding-coordinator: new HR changes/);
});

test('listener: a stuck job is stopped, even one that ignores the first signal', () => {
  const env = { VIT_JOB_TIMEOUT_MIN: '0.01' };
  assert.match(listen(desk([joiner]).d, { body: 'exec sleep 60', env }).out, /was stopped on scheduled pass/);
  const stubborn = `trap '' TERM\nexec sleep 60`;
  assert.match(listen(desk([joiner]).d, { body: stubborn, env }).out, /was stopped on scheduled pass/);
});

test('listener: the spending limit is passed to Claude when set', () => {
  assert.match(listen(desk([joiner]).d, { env: { VIT_JOB_MAX_USD: '2' } }).calls, /--max-budget-usd 2/);
});
