import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('clear all: the feed empties, it holds after a restart, and no ticket is touched', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-clear-')), port = 20000 + Math.floor(Math.random() * 20000), url = `http://127.0.0.1:${port}`;
  const desk = JSON.stringify({ next: 1002, tickets: [{ id: 'HD-1001', summary: 'x', status: 'new', comments: [{ body: 'hello' }] }] });
  fs.writeFileSync(path.join(d, 'tickets.json'), desk);
  const start = async () => {
    const p = spawn(process.execPath, [path.join(root, 'office/server.mjs')], { stdio: 'ignore', env: { PATH: process.env.PATH, HOME: d, SERVICEDESK_DATA_DIR: d, OFFICE_PORT: String(port) } });
    for (let i = 0; i < 80; i++) { try { await fetch(`${url}/api/state`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    return p;
  };
  const state = async () => (await fetch(`${url}/api/state`)).json();
  const clear = (headers) => fetch(`${url}/api/clear`, { method: 'POST', headers });
  let p = await start();
  try {
    const say = (text) => fetch(`${url}/events`, { method: 'POST', body: JSON.stringify({ type: 'status', agent: 'help-desk-tech', status: 'working', text }) });
    await say('before');
    assert.equal((await clear({})).status, 405, 'another website cannot press it');
    assert.equal((await state()).feed.length, 1);
    assert.equal((await clear({ 'x-vit-office': '1' })).status, 204);
    let s = await state(); assert.equal(s.feed.length, 0); assert.ok(Date.parse(s.cleared_at) > Date.now() - 5000);
    await say('after'); assert.deepEqual((await state()).feed.map((f) => f.text), ['after'], 'new activity still shows');
    p.kill('SIGKILL'); await new Promise((r) => p.on('exit', r)); p = await start();
    assert.equal((await state()).cleared_at, s.cleared_at);
    assert.equal(fs.readFileSync(path.join(d, 'tickets.json'), 'utf8'), desk);
  } finally { p.kill('SIGKILL'); }
});
