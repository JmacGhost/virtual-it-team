// What the full Settings test found (Settings > Tools, Guard rails, Keys, Sign-in and Restart).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSettings } from '../office/settings.mjs';
import { createAuth, hashPassword, totpCode } from '../office/auth.mjs';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const until = async (f, ms = 15000) => { const t = Date.now(); for (;;) { const v = await Promise.resolve().then(f).catch(() => null); if (v) return v; if (Date.now() - t > ms) return null; await new Promise((r) => setTimeout(r, 150)); } };
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-full-'));
  for (const f of ['config', 'claude-config', 'CLAUDE.md', '.env.example', 'office', 'chat', 'scripts', 'mcp', 'kb', 'package.json']) fs.cpSync(path.join(repo, f), path.join(root, f), { recursive: true, filter: (s) => !s.includes(`${path.sep}models${path.sep}`) });
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(root, 'node_modules'));
  fs.copyFileSync(path.join(root, '.env.example'), path.join(root, '.env'));
  fs.mkdirSync(path.join(root, 'data'));
  return root;
}

test('tools: the server is asked what it can do, only reading tools are suggested, and Access then works', async () => {
  const root = fixture();
  const s = createSettings({ root, install: () => ({ ok: true, output: '' }) });
  const extras = () => JSON.parse(fs.readFileSync(path.join(root, 'config/extra-mcp-servers.json'), 'utf8')).servers.desk;
  // our own service desk server stands in for a vendor's
  s.addServer({ name: 'desk', vendor: 'Desk', command: `node ${path.join(repo, 'mcp/servicedesk/server.mjs')}`, roles: [s.view().roles[0].id], keys: [] }, 'admin');
  assert.match(s.setAccess('desk', 'help-desk-tech', 'viewer', 'admin').note, /still has no tools/);
  const { tools, suggested } = await s.serverTools('desk');
  const level = (n) => tools.find((t) => t.name === n).level;
  assert.equal(suggested, true);
  assert.equal(level('servicedesk_get_ticket'), 'viewer');
  assert.equal(level('servicedesk_update_ticket'), 'none');
  assert.deepEqual(extras().tools.viewer, [], 'asking saves nothing');
  s.setServerTools('desk', { servicedesk_get_ticket: 'viewer', servicedesk_update_ticket: 'editor', servicedesk_search: 'none' }, 'admin');
  assert.deepEqual(extras().tools, { viewer: ['servicedesk_get_ticket'], editor: ['servicedesk_update_ticket'], lead: [] });
  assert.equal(extras().access['help-desk-tech'], 'viewer');
  assert.doesNotMatch(s.setAccess('desk', 'help-desk-tech', 'viewer', 'admin').note, /no tools/);
  assert.throws(() => s.setServerTools('desk', { 'bad name; rm': 'viewer' }, 'admin'), /Odd tool name/);
  await assert.rejects(s.serverTools('nope'), /No MCP server/);
});

test('guard rails: a number that would make the team check non-stop is refused', () => {
  const s = createSettings({ root: fixture(), install: () => ({ ok: true }) });
  assert.throws(() => s.setRule('VIT_LISTEN_INTERVAL_SEC', '0', 'admin'), /5 or more/);
  assert.throws(() => s.setRule('VIT_LISTEN_MAX_PARALLEL', '0', 'admin'), /1 or more/);
  assert.ok(s.setRule('VIT_SUPERVISE_EVERY_MIN', '0', 'admin').ok, '0 still means off where the label says so');
});

test('sign-in: a session ends when its account, password, role or provider is taken away', () => {
  const root = fixture();
  const a = createAuth({ root });
  const acct = (pw, role = 'senior-it') => ({ user: 'admin', role, hash: hashPassword(pw) });
  const set = (accounts, enabled = true) => a.save({ ...a.config(), local: { enabled, accounts } });
  const one = acct('correct horse battery');
  set([one]);
  const cookie = a.localLogin({ headers: { host: 'x' }, socket: {} }, 'admin', 'correct horse battery').cookies[0].split(';')[0];
  const who = () => a.user({ headers: { cookie }, socket: {} });
  assert.equal(who().role, 'senior-it');
  set([{ ...one, role: 'it' }]); assert.equal(who(), null, 'role changed');
  set([acct('another long password')]); assert.equal(who(), null, 'password changed');
  set([]); assert.equal(who(), null, 'account removed');
  set([one], false); assert.equal(who(), null, 'Local switched off');
  set([one]); assert.equal(who().role, 'senior-it');
  const sso = `vit_session=${a.sign({ sub: 'x', email: 'x@acme.test', role: 'it', provider: 'okta', exp: Date.now() + 1e6 })}`;
  const okta = (enabled) => { a.save({ ...a.config(), providers: { okta: { enabled, clientId: 'c' } } }); return a.user({ headers: { cookie: sso }, socket: {} }); };
  assert.equal(okta(true).role, 'it'); assert.equal(okta(false), null, 'provider switched off');
});

test('office: IT cannot act as someone else in chat, waiting restarts are remembered, idle agents do not block Restart', { timeout: 40000 }, async () => {
  const root = fixture();
  const sent = [];
  const chat = http.createServer(async (q, r) => { let b = ''; for await (const c of q) b += c; sent.push(JSON.parse(b || '{}')); r.end('{}'); });
  await new Promise((r) => chat.listen(0, '127.0.0.1', r));
  const probe = http.createServer(); await new Promise((r) => probe.listen(0, '127.0.0.1', r)); const port = probe.address().port; await new Promise((r) => probe.close(r));
  const a = createAuth({ root });
  a.save({ ...a.config(), on: true, local: { enabled: true, accounts: [{ user: 'boss', role: 'senior-it', hash: hashPassword('correct horse battery'), totp: 'JBSWY3DPEHPK3PXP' }, { user: 'tech@acme.test', role: 'it', hash: hashPassword('correct horse battery') }] } }); // senior IT Local accounts must have 2FA on
  const p = spawn(process.execPath, ['office/server.mjs'], { cwd: root, env: { PATH: process.env.PATH, OFFICE_PORT: String(port), CHAT_URL: `http://127.0.0.1:${chat.address().port}`, VIT_SETTINGS_RESTART: 'on' }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  const post = (u, body, cookie) => fetch(base + u, { method: 'POST', headers: { 'content-type': 'application/json', 'x-vit-settings': '1', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  const login = async (user) => { // password, then the 6-digit code where the account has 2FA on
    const r = await fetch(`${base}/auth/local`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ user, password: 'correct horse battery' }) });
    const c = (r.headers.get('set-cookie') || '').split(';')[0];
    if (!c.startsWith('vit_2fa=')) return c;
    const r2 = await fetch(`${base}/auth/local/2fa`, { method: 'POST', redirect: 'manual', headers: { cookie: c }, body: new URLSearchParams({ code: totpCode('JBSWY3DPEHPK3PXP') }) });
    return (r2.headers.getSetCookie?.() || [r2.headers.get('set-cookie') || '']).map((x) => x.split(';')[0]).find((x) => x.startsWith('vit_session=') || (x && !x.startsWith('vit_2fa='))) || '';
  };
  try {
    assert.ok(await until(async () => (await fetch(`${base}/login`)).ok));
    const boss = await login('boss'), tech = await login('tech@acme.test');
    await post('/chat/api/send', { from: 'Senior IT', text: 'approve HD-1' }, tech);
    assert.equal(sent.at(-1).from, 'tech@acme.test');
    await post('/chat/api/send', { from: 'sam@acme.test', text: 'testing' }, boss);
    assert.equal(sent.at(-1).from, 'sam@acme.test', 'senior IT can still test as someone');
    const portal = await (await fetch(`${base}/portal`, { headers: { cookie: tech } })).text();
    assert.ok(portal.includes('tech@acme.test') && !portal.includes('sam@contoso.com'));

    await post('/api/settings/ai', { provider: 'openai', model: 'm' }, boss); // applies to the next job: no restart
    await post('/api/settings/rule', { key: 'VIT_LISTEN_INTERVAL_SEC', value: '30' }, boss);
    const view = async () => (await fetch(`${base}/api/settings`, { headers: { cookie: boss } })).json();
    assert.ok(!(await view()).restartWhy.join().includes('AI engine'));
    assert.match((await view()).restartWhy.join(), /VIT_LISTEN_INTERVAL_SEC = 30/);
    await post('/api/settings/role-add', { name: 'facilities', title: 'Facilities', description: 'Desk moves and access cards', body: 'Work facilities tickets politely and well.' }, boss);
    const ids = async () => (await (await fetch(`${base}/api/state`, { headers: { cookie: boss } })).json()).agents.map((x) => x.id);
    assert.ok((await ids()).includes('facilities'));
    await post('/api/settings/role-remove', { name: 'facilities' }, boss);
    assert.ok(!(await ids()).includes('facilities'));

    await post('/events', { type: 'status', agent: 'help-desk-lead', status: 'working', text: 'x' });
    assert.deepEqual((await (await post('/api/settings/restart', {}, boss)).json()).busy, ['help-desk-lead']);
    await post('/events', { type: 'team-idle' });
    assert.deepEqual((await view()).busy, []);
    const gone = new Promise((r) => p.on('exit', r));
    assert.equal((await (await post('/api/settings/restart', {}, boss)).json()).ok, true);
    assert.equal(await gone, 0);
  } finally { p.kill(); chat.close(); }
});

test('listener: an agent whose run fails is reported idle again', { timeout: 40000 }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-idle-'));
  fs.mkdirSync(path.join(d, 'hr')); fs.writeFileSync(path.join(d, 'hr/people.json'), '[]');
  createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') }).createTicket({ summary: 'x', requester: 'a@acme.test' });
  const events = [];
  const office = http.createServer(async (q, r) => { let b = ''; for await (const c of q) b += c; events.push(JSON.parse(b)); r.end(); });
  await new Promise((r) => office.listen(0, '127.0.0.1', r));
  const bin = path.join(d, 'claude.sh'); fs.writeFileSync(bin, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const off = Object.fromEntries(['ASSET_REVIEW', 'ENDPOINT_REVIEW', 'NETWORK_REVIEW', 'SECURITY_BRIEFING', 'SECURITY_REVIEW', 'PROBLEM_REVIEW'].map((k) => [`VIT_${k}_EVERY_HOURS`, '0']));
  const p = spawn(process.execPath, [path.join(repo, 'scripts/ticket-listener.mjs')], { env: { PATH: process.env.PATH, HOME: d, SERVICEDESK_DATA_DIR: d, CLAUDE_BIN: bin, CHAT_GATEWAY: 'off', OFFICE_URL: `http://127.0.0.1:${office.address().port}`, VIT_SUPERVISE_EVERY_MIN: '0', ...off }, stdio: 'ignore' });
  try {
    assert.ok(await until(() => events.some((e) => e.type === 'team-idle')));
    assert.deepEqual(events.filter((e) => e.agent === 'help-desk-triage').map((e) => e.status), ['briefing', 'idle']);
  } finally { p.kill(); office.close(); }
});
