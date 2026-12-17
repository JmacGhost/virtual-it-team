import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createDeviceStore } from '../mcp/remote/store.mjs';
import { installer, officeUrl } from '../office/remote.mjs';
import { grants } from '../scripts/access-levels.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'enrol-token-1234567890';

function fixture(t0 = Date.parse('2026-12-05T10:00:00Z')) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-remote-'));
  const logs = [];
  let now = t0;
  const store = createDeviceStore({ dataDir: dir, env: { VIT_DEVICE_ENROL_TOKEN: TOKEN }, log: (ticket, body) => logs.push({ ticket, body }), now: () => now });
  const { id, key } = store.enrol({ token: TOKEN, name: 'MAC-1', user: 'A@co.com', platform: 'mac' });
  return { dir, store, logs, id, key, tick: (ms) => { now += ms; } };
}

test('a computer enrols only with the MDM token, then only with its own key, and follows the person\'s sign-in', () => {
  const { store, id, key } = fixture();
  assert.throws(() => store.enrol({ token: 'wrong', platform: 'mac' }), /Wrong enrolment token/);
  assert.throws(() => store.poll(id, 'not-the-key'), /Unknown device/);
  assert.deepEqual(store.poll(id, key), { session: null });
  assert.equal(store.list({ user: 'a@co.com' })[0].key_hash, undefined, 'the key hash is never listed');
  store.poll(id, key, { user: 'a.person@co.com' });
  assert.equal(store.list({ user: 'a.person@co.com' }).length, 1);
});

test('enrolment is off without a long enough token', () => {
  const store = createDeviceStore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'vit-remote-')), env: { VIT_DEVICE_ENROL_TOKEN: 'short' } });
  assert.throws(() => store.enrol({ token: 'short', platform: 'mac' }), /Enrolment is off/);
});

test('the agent asks, the person accepts, the agent runs commands and screenshots, and every step is on the ticket', () => {
  const { store, logs, id, key, dir } = fixture();
  assert.throws(() => store.requestSession({ device: id }), /A ticket is needed/);
  const { session } = store.requestSession({ device: id, ticket: 'HD-7', reason: 'Excel will not open your file', by: 'help-desk-tech' });
  assert.match(logs[0].body, /help-desk-tech asked to connect \(Excel will not open your file\)/);
  assert.throws(() => store.queue({ session, command: 'ls' }), /Wait for the person to accept/, 'nothing runs before the person accepts');
  const { ask } = store.poll(id, key);
  assert.equal(ask.id, session); assert.equal(ask.ticket, 'HD-7');
  store.answer(id, key, { session, action: 'accept' });
  assert.match(logs.at(-1).body, /the person accepted/);
  const c1 = store.queue({ session, command: 'ls ~/Library/Caches' });
  const c2 = store.queue({ session, type: 'screenshot' });
  const { commands } = store.poll(id, key);
  assert.deepEqual(commands.map((c) => c.type), ['command', 'screenshot']);
  store.result(id, key, { session, command: c1, exit: 0, output: 'com.microsoft.Excel' });
  store.result(id, key, { session, command: c2, exit: 0, image: Buffer.from('png').toString('base64') });
  assert.equal(store.command(session, c1).output, 'com.microsoft.Excel');
  assert.ok(fs.existsSync(path.join(dir, 'remote-screens', `${session}-${c2}.png`)));
  assert.ok(logs.some((l) => /ran `ls ~\/Library\/Caches` \(exit 0\)\n\ncom.microsoft.Excel/.test(l.body)));
  assert.ok(logs.some((l) => /took a screenshot/.test(l.body)));
  store.endSession(session, { summary: 'Cleared the Excel cache; file opens now.', by: 'help-desk-tech' });
  assert.match(logs.at(-1).body, /help-desk-tech disconnected\. Cleared the Excel cache/);
  assert.equal(store.poll(id, key).session, null, 'the computer sees the session is over');
  assert.throws(() => store.queue({ session, command: 'ls' }), /not open/);
});

test('declining, ending from the computer, and a pop-up that could not show are all logged, and nothing runs', () => {
  const { store, logs, id, key } = fixture();
  let { session } = store.requestSession({ device: id, ticket: 'HD-1' });
  store.poll(id, key); store.answer(id, key, { session, action: 'decline' });
  assert.match(logs.at(-1).body, /the person declined, so nothing was done/);
  ({ session } = store.requestSession({ device: id, ticket: 'HD-2' }));
  store.poll(id, key); store.answer(id, key, { session, action: 'failed', error: 'no one signed in' });
  assert.match(logs.at(-1).body, /couldn't be shown .* no one signed in/);
  ({ session } = store.requestSession({ device: id, ticket: 'HD-3' }));
  store.poll(id, key); store.answer(id, key, { session, action: 'accept' });
  store.queue({ session, command: 'echo hi' });
  store.answer(id, key, { session, action: 'end' });
  assert.match(logs.at(-1).body, /the person ended the session/);
  assert.equal(store.session(session).commands[0].status, 'cancelled');
});

test('one session per computer, requests nobody answers expire, and sessions end after 30 minutes', () => {
  const { store, logs, id, key, tick } = fixture();
  const { session } = store.requestSession({ device: id, ticket: 'HD-4' });
  assert.throws(() => store.requestSession({ device: id, ticket: 'HD-5' }), /already has a remote session/);
  store.poll(id, key); tick(13 * 60e3);
  assert.equal(store.session(session).status, 'expired');
  assert.match(logs.at(-1).body, /no answer to the request/);
  const s2 = store.requestSession({ device: id, ticket: 'HD-6' }).session;
  store.poll(id, key); store.answer(id, key, { session: s2, action: 'accept' });
  tick(31 * 60e3);
  assert.equal(store.poll(id, key).session, null);
  assert.match(logs.at(-1).body, /ended after 30 minutes/);
});

test('installers carry the office address and the helper; the helper asks before connecting', () => {
  for (const kind of ['sh', 'ps1']) {
    const s = installer(kind, 'https://it.example.com');
    assert.ok(s.includes('https://it.example.com') && !s.includes('__VIT_URL__') && !s.includes('__HELPER__'));
    assert.match(s, /wants to connect to your computer/);
    assert.match(s, /End session/);
  }
});

test('the remote server is in Access: viewers look, editors connect', () => {
  const extras = JSON.parse(fs.readFileSync(path.join(repo, 'config/extra-mcp-servers.json'), 'utf8')).servers;
  const g = grants({ remote: { ...extras.remote, enabled: true } }); // shipped off; switched on in Settings > Tools
  assert.ok(g['help-desk-tech'].includes('mcp__remote__remote_request_session'));
  assert.ok(g['help-desk-tech'].includes('mcp__remote__remote_run'));
  assert.ok(g['help-desk-triage'].includes('mcp__remote__remote_devices'));
  assert.ok(!g['help-desk-triage'].includes('mcp__remote__remote_run'));
  for (const t of ['remote_request_control', 'remote_click', 'remote_type', 'remote_key', 'remote_scroll', 'remote_drag']) {
    assert.ok(g['help-desk-tech'].includes(`mcp__remote__${t}`), `${t} for editors`);
    assert.ok(!g['help-desk-triage'].includes(`mcp__remote__${t}`), `${t} never for viewers`);
  }
});

test('every tool the remote server offers is listed in Access, and the Mac and Windows gates ask about the same words', () => {
  const extras = JSON.parse(fs.readFileSync(path.join(repo, 'config/extra-mcp-servers.json'), 'utf8')).servers.remote.tools;
  const listed = [...extras.viewer, ...extras.editor];
  const offered = [...fs.readFileSync(path.join(repo, 'mcp/remote/server.mjs'), 'utf8').matchAll(/reg\('(remote_\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(offered.filter((t) => !listed.includes(t)), [], 'a tool nobody can use');
  const words = (src, rx) => [...src.matchAll(rx)].map((m) => m[1]);
  const rs = fs.readFileSync(path.join(repo, 'device-helper/drive/src/gate.rs'), 'utf8');
  const sw = fs.readFileSync(path.join(repo, 'device-helper/drive/mac/vit-drive.swift'), 'utf8');
  const block = (src, a, b) => src.slice(src.indexOf(a), src.indexOf(b));
  const fromRs = words(block(rs, 'pub const RISKY_WORDS', '// RISKY-WORDS-END') + block(rs, 'pub const PASSWORD_WORDS', '// PASSWORD-WORDS-END'), /"((?:[^"\\]|\\.)*)"/g);
  const fromSw = words(block(sw, '// RISKY-WORDS-START', '// RISKY-WORDS-END'), /"((?:[^"\\]|\\.)*)"/g);
  assert.ok(fromRs.length > 400);
  assert.deepEqual(fromSw, fromRs, 'run device-helper/drive/sync-mac-lists.py after changing a list');
});

test('a one-time install code works once, within the hour, and the computer belongs to the person it was made for', () => {
  const { dir, store, tick } = fixture();
  for (const bad of ['', 'sam', 'sam@co', 'a b@co.com', "x'; rm@co.com"]) assert.throws(() => store.installCode({ user: bad }), /email address/);
  const { code } = store.installCode({ user: 'Sam@Co.com' });
  assert.match(code, /^once-[0-9a-f]{36}$/, 'safe to paste in a terminal');
  assert.ok(!fs.readFileSync(path.join(dir, 'devices.json'), 'utf8').includes(code), 'only its hash is kept');
  const d = store.enrol({ token: code, name: 'MAC-2', user: 'sams-mac-login', platform: 'mac' });
  store.poll(d.id, d.key, { user: 'sams-mac-login@other.com' });
  assert.equal(store.list({ user: 'sam@co.com' })[0].name, 'MAC-2', 'not the name of the Mac account');
  assert.throws(() => store.enrol({ token: code, platform: 'mac' }), /Wrong enrolment token/);
  const late = store.installCode({ user: 'sam@co.com' }).code; tick(61 * 60e3);
  assert.throws(() => store.enrol({ token: late, platform: 'mac' }), /expired/);
  const off = createDeviceStore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'vit-remote-')), env: {} });
  assert.ok(off.enrol({ token: off.installCode({ user: 'sam@co.com' }).code, platform: 'windows' }).key, 'works without an MDM token');
  for (const t of ['', undefined, 'constructor', '__proto__']) assert.throws(() => off.enrol({ token: t, platform: 'mac' }), /Enrolment is off/);
});

test('computers are told the https address', () => {
  assert.equal(officeUrl({ host: 'team.tail1.ts.net', 'x-forwarded-proto': 'http' }, ''), 'https://team.tail1.ts.net');
  assert.equal(officeUrl({ host: 'it.example.com', 'x-forwarded-proto': 'https' }, ''), 'https://it.example.com');
  assert.equal(officeUrl({ host: '192.168.1.5:4317' }, ''), 'http://192.168.1.5:4317');
  assert.equal(officeUrl({ host: '192.168.1.5:4317' }, 'https://it.example.com/'), 'https://it.example.com');
});

test('Mac helper: a computer this office does not know joins again by itself, but not because the office is down', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-helper-')), home = path.join(d, 'home'), state = path.join(home, 'Library/Application Support/VITHelper'), seen = [];
  let down = true;
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
    const p = new URLSearchParams(b), id = p.get('id'); seen.push(`${req.url} ${id || p.get('token')}`);
    if (down) return res.writeHead(502).end();
    if (req.url === '/device/enrol') return res.end('{"id":"dev-new","key":"k2"}');
    res.writeHead(id === 'dev-new' ? 200 : 401).end('{"session":null}');
  }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  fs.mkdirSync(state, { recursive: true }); fs.mkdirSync(path.join(d, 'bin'));
  fs.writeFileSync(path.join(state, 'device'), 'id=dev-old\nkey=k1\n');
  fs.writeFileSync(path.join(d, 'config'), `url=http://127.0.0.1:${srv.address().port}\ntoken=once-abc\ndomain=\n`);
  fs.writeFileSync(path.join(d, 'helper.sh'), fs.readFileSync(path.join(repo, 'device-helper/vit-helper.sh'), 'utf8').replace(/^CONF=.*$/m, `CONF="${d}/config"`));
  // stand-ins for the two Mac commands it needs here
  fs.writeFileSync(path.join(d, 'bin/plutil'), `#!/bin/sh\nexec "${process.execPath}" -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const v=process.argv[1].split(".").reduce((o,k)=>o&&o[k],JSON.parse(s));if(v==null)process.exit(1);console.log(v)})' "$2"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(d, 'bin/scutil'), '#!/bin/sh\necho MAC\n', { mode: 0o755 });
  const run = () => new Promise((r) => spawn('bash', [path.join(d, 'helper.sh')], { env: { PATH: `${d}/bin:${process.env.PATH}`, HOME: home }, stdio: 'ignore' }).on('exit', r));
  const device = () => { try { return fs.readFileSync(path.join(state, 'device'), 'utf8'); } catch { return null; } };
  try {
    await run(); assert.match(device(), /dev-old/, 'the office is down: keep the ID');
    down = false; await run(); assert.equal(device(), null); assert.ok(fs.existsSync(path.join(state, 'device.old')));
    await run(); assert.match(device(), /dev-new/); assert.ok(seen.includes('/device/enrol once-abc'));
    await run(); assert.match(device(), /dev-new/); assert.equal(seen.filter((x) => x.startsWith('/device/enrol')).length, 1);
  } finally { srv.close(); srv.closeAllConnections?.(); }
});

// ---- remote control: a second OK, the person's input pauses it, risky actions ask, everything on the ticket
function controlFixture() {
  const f = fixture();
  const { session } = f.store.requestSession({ device: f.id, ticket: 'HD-9', reason: 'Dock missing', by: 'help-desk-lead' });
  f.store.poll(f.id, f.key);
  f.store.answer(f.id, f.key, { session, action: 'accept' });
  return { ...f, session };
}
const jpeg = (w, h) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]).toString('base64');

test('controlling the mouse and keyboard needs the person to allow it, on top of accepting the session', () => {
  const { store, logs, id, key, session } = controlFixture();
  assert.throws(() => store.queue({ session, type: 'action', payload: { action: 'click', x: 1, y: 1 } }), /ask with remote_request_control/);
  const ask = store.queue({ session, type: 'control', payload: { reason: 'To switch the Dock back on' } });
  assert.match(logs.at(-1).body, /asked to control the mouse and keyboard \(To switch the Dock back on\)/);
  const { commands } = store.poll(id, key);
  assert.deepEqual(commands[0], { id: ask, type: 'control', command: '', payload: { reason: 'To switch the Dock back on' } });
  store.answer(id, key, { session, action: 'control_decline' });
  assert.equal(store.session(session).control, 'declined');
  assert.throws(() => store.queue({ session, type: 'action', payload: { action: 'type', text: 'x' } }), /declined/);
  store.queue({ session, type: 'control' });
  store.answer(id, key, { session, action: 'control_decline' });
  assert.throws(() => store.queue({ session, type: 'control' }), /declined remote control twice/, 'no nagging');
});

test('a new request is never taken by the check-in of a session that is ending, so the person always sees it', () => {
  const { store, id, key, session } = controlFixture();
  store.endSession(session, { by: 'help-desk-tech' });
  const { session: next } = store.requestSession({ device: id, ticket: 'HD-9', by: 'help-desk-tech' });
  assert.deepEqual(store.poll(id, key, { in_session: session }), { session: null }, 'the old loop is told nothing');
  assert.equal(store.session(next).status, 'requested');
  assert.equal(store.poll(id, key, { in_session: '' }).ask.id, next, 'the next ordinary check-in asks the person');
});

test('remote control that the computer can\'t start yet is not a decline, and can be asked for again', () => {
  const { store, logs, id, key, session } = controlFixture();
  store.queue({ session, type: 'control' });
  store.answer(id, key, { session, action: 'control_failed', error: "macOS hasn't allowed IT Support Helper Accessibility yet" });
  assert.equal(store.session(session).control, 'unavailable');
  assert.match(logs.at(-1).body, /remote control couldn't start, so nothing was done: macOS hasn't allowed IT Support Helper Accessibility yet/);
  assert.throws(() => store.queue({ session, type: 'action', payload: { action: 'key', keys: 'escape' } }), /couldn't start on the computer: macOS hasn't allowed/);
  for (let i = 0; i < 3; i++) {
    store.queue({ session, type: 'control' });
    store.answer(id, key, { session, action: 'control_failed', error: 'still off' });
  }
  store.queue({ session, type: 'control' });
  store.answer(id, key, { session, action: 'control_allow' });
  assert.equal(store.session(session).control, 'on');
});

test('clicks use the latest screenshot\'s size, and the person\'s input pauses control until they let it carry on', () => {
  const { store, logs, id, key, session } = controlFixture();
  store.queue({ session, type: 'control' });
  store.answer(id, key, { session, action: 'control_allow' });
  assert.match(logs.at(-1).body, /allowed help-desk-lead to control the mouse and keyboard/);
  assert.throws(() => store.queue({ session, type: 'action', payload: { action: 'click', x: 10, y: 10 } }), /Take a screenshot first/);
  const s1 = store.queue({ session, type: 'screenshot' });
  store.poll(id, key);
  store.result(id, key, { session, command: s1, exit: 0, image: jpeg(1600, 900) });
  const c = store.queue({ session, type: 'action', payload: { action: 'click', x: 800, y: 450 } });
  const sent = store.poll(id, key).commands.find((x) => x.id === c);
  assert.deepEqual(sent.payload, { action: 'click', x: 800, y: 450, img_w: 1600, img_h: 900 }, 'the computer maps the screenshot pixels to its screen');
  store.result(id, key, { session, command: c, exit: 0, output: JSON.stringify({ ok: true, did: 'click at (800, 450)', target: { role: 'button', name: 'Dock & Menu Bar' } }) });
  assert.match(logs.at(-1).body, /clicked at \(800, 450\) on button "Dock & Menu Bar"/);

  const t = store.queue({ session, type: 'action', payload: { action: 'type', text: 'Dock' } });
  store.poll(id, key);
  store.result(id, key, { session, command: t, exit: 0, output: JSON.stringify({ paused: true }) });
  assert.equal(store.session(session).control, 'paused');
  assert.match(logs.at(-1).body, /paused, the person used their own mouse or keyboard. Nothing was done/);
  assert.throws(() => store.queue({ session, type: 'action', payload: { action: 'key', keys: 'return' } }), /Control is paused/);
  store.answer(id, key, { session, action: 'control_resume' });
  assert.equal(store.session(session).control, 'on');
  store.answer(id, key, { session, action: 'control_stop' });
  assert.equal(store.session(session).control, 'stopped');
  assert.match(logs.at(-1).body, /stopped remote control/);
});

test('a risky action the person cancels, and one they let go ahead, are both on the ticket', () => {
  const { store, logs, id, key, session } = controlFixture();
  store.queue({ session, type: 'control' });
  store.answer(id, key, { session, action: 'control_allow' });
  const k = store.queue({ session, type: 'action', payload: { action: 'key', keys: 'cmd+q' } });
  store.poll(id, key);
  store.result(id, key, { session, command: k, exit: 0, output: JSON.stringify({ cancelled: true, why: 'press cmd+q (closes or quits an app)' }) });
  assert.match(logs.at(-1).body, /the person cancelled: press cmd\+q \(closes or quits an app\). Nothing was done/);
  const k2 = store.queue({ session, type: 'action', payload: { action: 'key', keys: 'cmd+q' } });
  store.poll(id, key);
  store.result(id, key, { session, command: k2, exit: 0, output: JSON.stringify({ ok: true, did: 'pressed cmd+q', confirmed_by_person: true }) });
  assert.match(logs.at(-1).body, /pressed cmd\+q\. \(The person was shown a countdown first and let it go ahead.\)/);
  const p = store.queue({ session, type: 'action', payload: { action: 'type', text: 'hunter2' } });
  store.poll(id, key);
  store.result(id, key, { session, command: p, exit: 0, output: JSON.stringify({ refused: true }) });
  assert.match(logs.at(-1).body, /refused to type into a password field/);
});

test('the installers carry the remote control parts, and the office serves only known add-on files', async () => {
  const mac = installer('sh', 'https://it.example.com'), win = installer('ps1', 'https://it.example.com');
  assert.match(mac, /"\$DRIVE" permissions/, 'the Mac helper asks macOS for the permissions');
  assert.match(mac, /IT Support Helper.app\/Contents\/MacOS\/vit-drive/);
  assert.match(win, /\/device\/drive\/vit-drive-windows-\$arch\.exe/);
  assert.match(win, /--confirmed/);
});

test('Windows helper: no type calls written straight into -ArgumentList (Windows PowerShell 5.1 splits them)', () => {
  const ps = fs.readFileSync(new URL('../device-helper/vit-helper.ps1', import.meta.url), 'utf8');
  const bad = ps.split('\n').filter((l) => /-ArgumentList\b[^|]*,\s*\[[\w.]+\]::/.test(l));
  assert.deepEqual(bad, []);
});

test('a control question nobody answered (the helper stopped) expires, so the agent can ask again', () => {
  const { store, logs, session, tick } = controlFixture();
  store.queue({ session, type: 'control' });
  assert.throws(() => store.queue({ session, type: 'control' }), /Already waiting/);
  tick(60e3);
  assert.equal(store.session(session).control, 'asked', 'the person still has time to answer');
  tick(150e3);
  assert.equal(store.session(session).control, 'unavailable');
  assert.match(logs.at(-1).body, /never answered the question about control.*You can ask again/);
  store.queue({ session, type: 'control' });
  assert.equal(store.session(session).control, 'asked');
});
