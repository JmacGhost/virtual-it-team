import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('tickets show on Triage, joiners start at the Source of Truth', { timeout: 40000 }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-sot-'));
  fs.mkdirSync(path.join(d, 'hr'));
  fs.writeFileSync(path.join(d, 'hr/people.json'), '[]');
  const events = [];
  const office = http.createServer(async (q, r) => { let b = ''; for await (const c of q) b += c; events.push(JSON.parse(b)); r.end(); });
  await new Promise((r) => office.listen(0, '127.0.0.1', r));
  // stands in for Claude: fires the same start and stop hooks a real run does
  const hook = path.join(root, 'hooks/office-event.mjs'), bin = path.join(d, 'claude.sh');
  fs.writeFileSync(bin, `#!/bin/sh\necho '{"prompt":"a job"}' | "${process.execPath}" "${hook}" prompt\necho '{}' | "${process.execPath}" "${hook}" stop\n`, { mode: 0o755 });
  const off = Object.fromEntries(['ASSET_REVIEW', 'ENDPOINT_REVIEW', 'NETWORK_REVIEW', 'SECURITY_BRIEFING', 'SECURITY_REVIEW', 'PROBLEM_REVIEW'].map((k) => [`VIT_${k}_EVERY_HOURS`, '0']));
  const env = { PATH: process.env.PATH, HOME: d, SERVICEDESK_DATA_DIR: d, CLAUDE_BIN: bin, OFFICE_URL: `http://127.0.0.1:${office.address().port}`, VIT_SUPERVISE_EVERY_MIN: '0', ...off };
  const once = () => new Promise((r) => spawn(process.execPath, [path.join(root, 'scripts/ticket-listener.mjs'), '--once'], { env, stdio: 'ignore' }).on('exit', r));
  const agents = () => new Set(events.map((e) => e.agent).filter(Boolean));
  try {
    createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') }).createTicket({ summary: 'No sound', requester: 'a@contoso.com' });
    await once();
    assert.ok(agents().has('help-desk-triage'));
    assert.ok(!agents().has('main'), 'a ticket never shows on the Source of Truth');
    events.length = 0;
    fs.writeFileSync(path.join(d, 'hr/people.json'), JSON.stringify([{ key: 'HR-1', name: 'Sam Patel', status: 'hired' }]));
    await once();
    assert.match(events.find((e) => e.agent === 'main').text, /New starter in HR: Sam Patel/);
    assert.ok(agents().has('onboarding-coordinator'));
  } finally { office.close(); }
});
