#!/usr/bin/env node
// Live office for the Virtual IT Team. No dependencies.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createSettings, settingsAllowed, whoFrom } from './settings.mjs';
import { createAuth, allowed, hashPassword } from './auth.mjs';
import { qrSvg } from './qr.mjs';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { handleDevice } from './remote.mjs';
import { createUpdater } from './update.mjs';
import { createSandbox } from './sandbox.mjs';
import { createHr } from '../mcp/integrations/lib.mjs';
import { appsView } from '../mcp/integrations/apps.mjs';
import { createReporter } from './report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const reporter = createReporter({ root, version: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version });
const PORT = Number(process.env.OFFICE_PORT || 4317);
const HOST = process.env.OFFICE_HOST || '127.0.0.1';
const TICKETS = process.env.SERVICEDESK_DATA_DIR
  ? path.join(process.env.SERVICEDESK_DATA_DIR, 'tickets.json')
  : path.join(root, 'data', 'tickets.json');
const STATUSES = ['idle', 'briefing', 'working', 'reporting', 'done', 'meeting', 'problem'];

const team = JSON.parse(fs.readFileSync(path.join(here, 'team.json'), 'utf8'));
const agents = new Map();
for (const d of team.departments)
  for (const a of d.agents)
    agents.set(a.id, { ...a, department: d.id, role: a.role || readRole(a.id), status: 'idle', activity: [] });

const feed = [];
// roles added in Settings show in the office straight away, and leave it when they are removed
const customIds = new Set();
function syncCustomRoles() {
  const now = new Map(settings.customRoles().map((r) => [r.name, r]));
  for (const id of customIds) if (!now.has(id)) { agents.delete(id); customIds.delete(id); }
  for (const [id, r] of now) {
    customIds.add(id);
    const label = r.title || id.replace(/help-desk/g, 'helpdesk').replace(/-/g, ' ').replace(/\b./g, (c) => c.toUpperCase());
    agents.set(id, { emoji: '🧩', status: 'idle', activity: [], ...agents.get(id), id, name: label, department: 'helpdesk', role: r.description });
  }
}
const clients = new Set();

function readRole(id) {
  const f = path.join(root, '.claude', 'agents', `${id}.md`);
  if (!fs.existsSync(f)) return 'Planned role, not built yet.';
  const m = fs.readFileSync(f, 'utf8').match(/^description:\s*(.+)$/m);
  return m ? m[1].trim() : '';
}
// "Clear all" (chat, live feed and ticket board): the office shows only what is newer, on every device and after a restart. Nothing is deleted.
const CLEARED = path.join(path.dirname(TICKETS), 'office-cleared.json');
let clearedAt = (() => { try { return JSON.parse(fs.readFileSync(CLEARED, 'utf8')).at || null; } catch { return null; } })();
function clearOffice() {
  clearedAt = new Date().toISOString();
  feed.length = 0;
  fs.mkdirSync(path.dirname(CLEARED), { recursive: true });
  fs.writeFileSync(CLEARED, JSON.stringify({ at: clearedAt }));
  broadcast();
}
function tickets() {
  try {
    let usage = {}; try { usage = JSON.parse(fs.readFileSync(path.join(path.dirname(TICKETS), 'ai-usage.json'), 'utf8')); } catch {} // written by the listener
    return JSON.parse(fs.readFileSync(TICKETS, 'utf8')).tickets.map(({ comments, ...t }) => ({ ...t, comment_count: comments.length, ...(usage[t.id] ? { ai_usage: usage[t.id] } : {}) }));
  } catch {
    return [];
  }
}
// Sandbox (VIT_SANDBOX_DAYS): wipes itself and starts fresh every N days; restarting afterwards starts the listener fresh too
const sandbox = createSandbox({ root, log: (m) => console.log(m) });
function afterSandboxWipe() {
  feed.length = 0; clearedAt = null;
  broadcast();
  if (!supervised()) relaunch();
  setTimeout(() => process.exit(0), 500);
}
function state() {
  return { company: team.company, departments: team.departments.map((d) => ({ id: d.id, name: d.name, color: d.color })), agents: [...agents.values()], feed: feed.slice(-100), cleared_at: clearedAt, tickets: tickets(), sandbox: sandbox.info() };
}
function broadcast() {
  const data = `data: ${JSON.stringify(state())}\n\n`;
  for (const res of clients) res.write(data);
}

function applyEvent(ev) {
  const at = new Date().toISOString();
  if (ev.type === 'status') {
    let a = agents.get(ev.agent);
    if (!a) {
      a = { id: ev.agent, name: ev.agent, emoji: '🤖', department: 'helpdesk', role: readRole(ev.agent), status: 'idle', activity: [] };
      agents.set(ev.agent, a);
    }
    if (STATUSES.includes(ev.status)) a.status = ev.status;
    if (ev.text) {
      a.activity.push({ at, text: ev.text });
      a.activity = a.activity.slice(-20);
    }
    feed.push({ at, agent: a.id, status: a.status, text: ev.text || a.status });
  } else if (ev.type === 'team-idle') {
    for (const a of agents.values()) if (['briefing', 'working', 'reporting'].includes(a.status)) a.status = 'idle';
  } else if (ev.type === 'ticket') {
    const t = ev.ticket;
    feed.push({ at, agent: t.assignee, status: 'ticket', text: `${t.id} ${ev.action}: ${t.summary} [${t.priority} · ${t.status}]` });
    const assignee = agents.get(t.assignee);
    if (assignee && t.priority === 'P1' && !['resolved', 'closed'].includes(t.status)) assignee.status = 'problem';
  } else if (ev.type === 'workflow') {
    const w = ev.workflow;
    const text = w.complete ? `${w.ticket.id} ${w.ticket.summary}: COMPLETE` : `${w.ticket.id} ${w.progress}: ${w.current_step?.title} (${ev.action.replace('_', ' ')})`;
    feed.push({ at, agent: w.current_step?.agent || 'onboarding-coordinator', status: 'workflow', text });
    if (w.complete) { const a = agents.get('onboarding-coordinator'); if (a) a.status = 'done'; }
  } else if (ev.type === 'handoff') {
    // agents passing work to each other: shown in the feed and as a line over the giver's head
    const text = ev.action ? `🤝 ${ev.handoffId} ${ev.action === 'done' ? 'done' : 'returned'} → back to ${ev.to} on ${ev.ticketId}: ${ev.summary || ''}` : `🤝 handed ${ev.ticketId} to ${ev.to}: ${ev.summary || ''}`;
    const a = agents.get(ev.from);
    if (a) { a.activity.push({ at, text }); a.activity = a.activity.slice(-20); }
    const b = agents.get(ev.to);
    if (b && !ev.action) b.status = 'working';
    feed.push({ at, agent: ev.from, status: 'handoff', text });
  } else if (ev.type === 'brain') {
    feed.push({ at, agent: ev.by, status: 'brain', text: `🧠 ${ev.reinforced ? 'reinforced' : 'learned'}: ${ev.title}` });
  } else if (ev.type === 'comment') {
    const c = ev.comment || {};
    const author = String(c.author || '');
    const fromUser = author.startsWith('user:') || author.includes('@');
    const short = (s) => (s.length > 160 ? s.slice(0, 157) + '…' : s);
    if (fromUser) {
      feed.push({ at, agent: author.replace(/^user:/, ''), status: 'comment', text: `💬 ${ev.ticketId}: ${short(String(c.body || ''))}` });
    } else if (c.visibility === 'public' && agents.has(author)) {
      // an agent talking to the user: show it as a speech bubble over their head
      const a = agents.get(author);
      a.status = 'reporting';
      a.activity.push({ at, text: `💬 ${short(String(c.body || ''))}` });
      a.activity = a.activity.slice(-20);
      feed.push({ at, agent: author, status: 'comment', text: `replied on ${ev.ticketId}: ${short(String(c.body || ''))}` });
    } else {
      feed.push({ at, agent: author, status: 'comment', text: `${ev.ticketId} ${c.visibility || 'internal'} note` });
    }
  }
  if (feed.length > 500) feed.splice(0, feed.length - 500);
  broadcast();
}

// Reflect ticket file changes made by any process.
let lastMtime = 0;
setInterval(() => {
  try {
    let m = fs.statSync(TICKETS).mtimeMs;
    try { m += fs.statSync(path.join(path.dirname(TICKETS), 'ai-usage.json')).mtimeMs; } catch {} // AI use per ticket, written by the listener
    if (m !== lastMtime) {
      lastMtime = m;
      broadcast();
    }
  } catch {}
}, 1500);

// Changes when the pages do. An open page that reconnects after an update sees a new one and reloads itself.
const PAGE_VERSION = ['3d.html', 'office3d.js', 'office3d.css', 'index.html', 'office.js', 'office.css'].reduce((h, f) => h.update(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'public', f))), crypto.createHash('sha256')).digest('hex').slice(0, 12);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };
const THREE_DIR = path.join(root, 'node_modules', 'three');

// The test chat lives in the chat gateway (started by npm run listen); the office page talks to it through here.
const CHAT_URL = process.env.CHAT_URL || `http://127.0.0.1:${process.env.CHAT_PORT || 4318}`;
async function proxyChat(req, res, url) {
  try {
    let body;
    if (req.method === 'POST') { body = ''; for await (const c of req) { body += c; if (body.length > 64e3) return res.writeHead(413).end(); } }
    // only senior IT may use the test chat as someone else: everyone else reads and writes as themselves,
    // so nobody can approve a change by typing "Senior IT" or a manager's name
    if (req.vitUser && req.vitUser.role !== 'senior-it') {
      const me = String(req.vitUser.email || req.vitUser.name).toLowerCase();
      url.searchParams.set('user', me);
      if (body) { const j = JSON.parse(body); body = JSON.stringify({ ...j, from: me, user: me }); }
    }
    const r = await fetch(CHAT_URL + url.pathname.replace(/^\/chat/, '') + url.search, { method: req.method, headers: { 'content-type': 'application/json' }, body });
    res.writeHead(r.status, { 'content-type': 'application/json' });
    res.end(await r.text());
  } catch {
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'The chat is off. Start it with: npm run listen' }));
  }
}

// ⚙️ Settings for senior IT (office/settings.mjs). Only where a login protects the office, or on this machine.
const auth = createAuth({ root });
const localDesk = (process.env.SERVICEDESK_BACKEND || 'local') === 'local' ? createLocalBackend({ dataDir: path.dirname(TICKETS), kbDir: path.join(root, 'kb') }) : null;
const settings = createSettings({ root, auth, sd: localDesk });
const updater = createUpdater({ root });
// what is waiting for a restart: kept until this process restarts, so reloading the page doesn't lose it
const restartWhy = new Set();
// Docker / systemd start us again when we exit; on a plain machine (npm run office + npm run listen) we start ourselves again
const supervised = () => fs.existsSync('/.dockerenv') || !!process.env.INVOCATION_ID || process.env.VIT_SETTINGS_RESTART === 'on' || process.env.VIT_START_ALL === '1'; // npm start (start-all.sh) starts us again too
function relaunch() {
  const log = (f) => `>> "${path.join(root, 'data', f)}" 2>&1`;
  // stop this folder's listener (only processes whose working folder is this install), wait for the office to exit, start both
  const sh = `sleep 1
for p in $(pgrep -f 'scripts/ticket-listener.mjs'); do [ "$(lsof -a -d cwd -p $p -Fn 2>/dev/null | sed -n 's/^n//p')" = "${root}" ] && kill $p; done
while kill -0 ${process.pid} 2>/dev/null; do sleep 0.5; done
cd "${root}" && mkdir -p data
if [ -f .env ]; then set -a; . ./.env; set +a; fi
nohup node office/server.mjs ${log('office.log')} &
nohup node scripts/ticket-listener.mjs ${log('listen.log')} &`;
  spawn('/bin/sh', ['-c', sh], { cwd: root, detached: true, stdio: 'ignore' }).unref();
}
syncCustomRoles();
const busyAgents = () => [...agents.values()].filter((a) => ['briefing', 'working'].includes(a.status)).map((a) => a.id);
async function handleSettings(req, res, url) {
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
  if (!settingsAllowed(req)) return send(403, { error: 'Settings are for senior IT: sign in to the office with a senior IT login (VIT_SETTINGS=on, VIT_SETTINGS_USERS), or open it on the server itself.' });
  if (req.method === 'GET' && url.pathname === '/api/settings') return send(200, { ...settings.view(), busy: busyAgents(), restartWhy: [...restartWhy], canRestart: true, devReports: reporter.enabled() });
  if (req.method === 'GET' && url.pathname === '/api/settings/setup') return send(200, settings.setupView());
  // apps, owners, approvals and who has access (read-only)
  if (req.method === 'GET' && url.pathname === '/api/settings/apps') {
    const dataDir = path.dirname(TICKETS);
    return send(200, await appsView({ dataDir, configDir: process.env.VIT_CONFIG_DIR || path.join(root, 'config'), sd: localDesk, hr: createHr({ env: process.env, dataDir }) }));
  }
  if (req.method !== 'POST') return send(405, { error: 'POST only' });
  // only the Settings page itself: a custom header (no cross-site form can send it) and the same origin
  if (req.headers['x-vit-settings'] !== '1') return send(403, { error: 'missing x-vit-settings header' });
  if (!sameOrigin(req)) return send(403, { error: 'wrong origin' });
  let body = '';
  for await (const c of req) { body += c; if (body.length > 256e3) return send(413, { error: 'too big' }); }
  const j = JSON.parse(body || '{}');
  const by = whoFrom(req);
  const action = url.pathname.replace('/api/settings/', '');
  try {
    const out = {
      agent: () => settings.saveAgent(j.name, j, by),
      'role-add': () => settings.addRole(j, by),
      chat: () => settings.setChat(j, by),
      'role-remove': () => settings.removeRole(j.name, by),
      rules: () => settings.saveTeamRules(j.text, by),
      'server-enabled': () => settings.setServerEnabled(j.name, j.enabled, by),
      access: () => settings.setAccess(j.server, j.agent, j.level, by),
      'server-add': () => settings.addServer(j, by),
      'server-quick': () => settings.addQuickServer(j.id, by),
      'server-quick-remove': () => settings.removeQuickServer(j.id, by),
      'server-tools': () => settings.serverTools(j.name),
      'server-tools-save': () => settings.setServerTools(j.name, j.tools, by),
      'server-remove': () => settings.removeServer(j.name, by),
      'tool-group': () => settings.saveToolGroup(j, by),
      'tool-group-remove': () => settings.removeToolGroup(j.id, by),
      'tool-grant': () => settings.setToolGrant(j, by),
      'tool-apps-managed': () => settings.setToolAppsManaged(j, by),
      'tool-catalog': () => settings.refreshToolCatalog(j.server, by),
      rule: () => settings.setRule(j.key, j.value, by),
      ai: () => settings.setAi(j, by),
      'ai-models': () => settings.aiModels(j),
      'ai-test': () => settings.testAi(j),
      'claude-signin': () => settings.claudeSignIn(j, by),
      'claude-signin-status': () => settings.claudeSignInStatus(),
      'claude-signin-code': () => settings.claudeSignInCode(j.code, by),
      'claude-trust': () => settings.trustClaudeFolder(by),
      'claude-signout': () => settings.claudeSignOut(by),
      'mcp-auth': () => settings.mcpAuth(),
      'mcp-signin': () => settings.mcpSignIn(String(j.name || ''), by),
      'mcp-signin-paste': () => settings.mcpSignInPaste(String(j.name || ''), j.address),
      'mcp-signin-status': () => settings.mcpSignInStatus(String(j.name || '')),
      key: () => settings.setKey(j.key, j.value, by),
      'device-code': () => settings.deviceCode(j, by),
      'key-add': () => settings.addKey(j, by),
      'key-remove': () => settings.removeKey(j.key, by),
      'sso-provider': () => settings.setSsoProvider(j.id, j, by),
      'sso-roles': () => settings.setSsoRoles(j, by),
      'sso-login': () => settings.setSsoLogin(j, by),
      'sso-local-add': () => settings.addLocalAccount(j, by),
      'sso-local-remove': () => settings.removeLocalAccount(j.user, by),
      'setup-test': () => settings.setupTest(j.what),
      'setup-done': () => settings.setupDone(by),
      'setup-step': () => settings.setupStep(String(j.step || ''), by),
      'setup-save': () => settings.setupSave(j, by),
      'update-check': () => updater.check(),
      update: async () => {
        const busy = busyAgents();
        if (busy.length && !j.force) return { ok: false, busy, detail: `Not updating: ${busy.join(', ')} ${busy.length > 1 ? 'are' : 'is'} working. Try again when they finish, or press Update anyway.` };
        const r = await updater.apply();
        if (!r.ok) return r;
        if (fs.existsSync('/.dockerenv') || process.env.VIT_SETTINGS_RESTART === 'on') { setTimeout(() => process.exit(0), 1500); return { ...r, restarting: true, detail: r.detail + ' Restarting the team: the office comes back in about 30 seconds.' }; }
        return { ...r, detail: r.detail + ' Restart it now: stop and start npm run office and npm run listen.' };
      },
      restart: () => {
        const busy = busyAgents();
        if (busy.length && !j.force) return { ok: false, busy, detail: `Not restarting: ${busy.join(', ')} ${busy.length > 1 ? 'are' : 'is'} working. Try again when they finish, or press Restart anyway: their work stops, and the Helpdesk Lead picks up open tickets.` };
        if (!supervised()) relaunch();
        setTimeout(() => process.exit(0), 500); // start-all.sh stops the listener too and Docker starts both again
        return { ok: true, detail: 'Restarting the team. The office comes back in about 30 seconds.' };
      },
      'report-problem': () => reporter.send({ text: j.text, page: j.page, includeLogs: j.logs !== false }, by),
    }[action];
    if (!out) return send(404, { error: 'unknown setting' });
    const r = await out();
    if (r.restart) restartWhy.add(r.detail);
    if (action === 'role-add' || action === 'role-remove' || action === 'agent') { syncCustomRoles(); broadcast(); }
    return send(200, r);
  } catch (e) {
    return send(400, { error: e.message });
  }
}

// ── Office sign-in (office/auth.mjs, set up in Settings > Sign-in)
// Browsers send "Origin: null" on a form post when the page has Referrer-Policy: no-referrer (the Caddy front sets it).
// Then the browser's own Sec-Fetch-Site says whether the post came from this site.
function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return true;
  if (o === 'null') return [undefined, 'same-origin'].includes(req.headers['sec-fetch-site']);
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}
const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function loginPage(res, { req = null, next = '/', error = '', code: askCode = false } = {}, code = 200) {
  const c = auth.config();
  const buttons = auth.enabledProviders(c).map((p) => `<a class="b" href="/auth/start/${esc(p.id)}?next=${encodeURIComponent(next)}">Sign in with ${esc(p.name)}</a>`).join('');
  const local = askCode
    ? `<form method="post" action="/auth/local/2fa"><input type="hidden" name="next" value="${esc(next)}"><label>6-digit code from your authenticator app<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required autofocus></label><button>Verify</button></form>`
    : auth.localAccounts(c).length
    ? `<form method="post" action="/auth/local"><input type="hidden" name="next" value="${esc(next)}"><label>User name<input name="user" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label><button>Sign in</button></form>` : '';
  res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY' });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Virtual IT Team</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#05070F;color:#E9EDF7;font:15px/1.5 "IBM Plex Sans",system-ui,sans-serif}main{width:min(380px,92vw);background:#0B1020;border:1px solid #1A2236;border-radius:12px;padding:28px}.mark{display:block;margin:0 0 16px}h1{font-size:20px;font-weight:600;margin:0 0 18px}.b,button{display:block;width:100%;box-sizing:border-box;text-align:center;padding:11px;margin:8px 0;border-radius:8px;border:1px solid #2B3243;background:transparent;color:#fff;text-decoration:none;font:inherit;font-weight:600;cursor:pointer}button{background:#1F6BFF;border-color:#1F6BFF}button:hover{background:#1858D6}.b:hover{background:#0F1629}label{display:block;margin:10px 0;color:#8E98B3;font-size:13.5px}input{display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:9px;border-radius:8px;border:1px solid #1A2236;background:#05070F;color:#fff;font:inherit}input:focus{outline:none;border-color:#4D8CFF}.err{background:rgba(255,107,107,.12);border:1px solid rgba(255,107,107,.4);color:#FFC9C9;padding:10px;border-radius:8px}hr{border:0;border-top:1px solid #1A2236;margin:16px 0}</style></head>
<body><main><svg class="mark" width="40" height="40" viewBox="0 0 256 256" aria-hidden="true"><rect x="6" y="6" width="244" height="244" rx="56" fill="#05070F" stroke="#1F6BFF" stroke-width="12"/><path fill="#fff" d="M58 66H104L146 194H112Z"/><path fill="#fff" d="M154 66H200L170 158L136 136Z"/></svg><h1>Sign in to the Virtual IT Team</h1>${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}${buttons}${buttons && local ? '<hr>' : ''}${local}${!buttons && !local ? firstRun(req, next) : ''}</main></body></html>`);
}
// No account and no sign-in provider yet: on the server itself, create the first senior IT admin here
// (password, then 2FA on My account). From anywhere else, nothing can be created; the office is still open.
function firstRun(req, next) {
  if (req && loopback(req)) return `<p>Create the admin account for this office. It's senior IT: it opens Settings, tickets and approvals. You'll set up 2FA straight after.</p><form method="post" action="/auth/setup"><input type="hidden" name="next" value="${esc(next)}"><label>User name<input name="user" autocomplete="username" value="admin" required></label><label>Password (12 characters or more)<input name="password" type="password" autocomplete="new-password" minlength="12" required></label><label>Password again<input name="password2" type="password" autocomplete="new-password" minlength="12" required></label><button>Create admin account</button></form>`;
  return `<p>Sign-in isn't set up yet, so the office is open on this network.</p><a class="b" href="/">Open the office</a><p>To add your admin account, open this page on the server itself (http://localhost:4317/login).</p>`;
}
async function handleAuth(req, res, url) {
  const go = (location, cookies = []) => { res.writeHead(302, { location, 'set-cookie': cookies, 'cache-control': 'no-store' }); res.end(); };
  const next = url.searchParams.get('next') || '/';
  try {
    if (url.pathname === '/login') return loginPage(res, { req, next });
    if (url.pathname === '/auth/logout') return go(auth.loginOn() ? '/login' : '/', auth.logout(req));
    if (url.pathname === '/auth/setup' && req.method === 'POST') {
      const c = auth.config();
      if (!sameOrigin(req) || !loopback(req)) return loginPage(res, { req, error: 'Create the first admin on the server itself' }, 403);
      if (auth.localAccounts(c).length || auth.enabledProviders(c).length) return loginPage(res, { req, error: 'Sign-in is already set up: sign in instead' }, 409);
      let body = ''; for await (const ch of req) { body += ch; if (body.length > 4e3) return res.writeHead(413).end(); }
      const f = new URLSearchParams(body);
      const u = String(f.get('user') || '').trim().toLowerCase(), pw = String(f.get('password') || '');
      try {
        if (!/^[a-z0-9][\w.@-]{0,59}$/.test(u)) throw new Error('A user name is letters, numbers, dots, dashes or an email address');
        if (pw.length < 12) throw new Error('Use a password of 12 characters or more');
        if (pw !== f.get('password2')) throw new Error("The two passwords don't match");
      } catch (e) { return loginPage(res, { req, error: e.message }, 400); }
      auth.save({ ...c, on: true, local: { enabled: true, accounts: [{ user: u, role: 'senior-it', hash: hashPassword(pw) }] } });
      return go('/account', auth.localLogin(req, u, pw).cookies);
    }
    if (url.pathname === '/auth/me') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(JSON.stringify(auth.user(req) || null)); }
    if (url.pathname === '/auth/local' && req.method === 'POST') {
      if (!sameOrigin(req)) return loginPage(res, { req, error: 'Wrong origin' }, 403);
      let body = ''; for await (const c of req) { body += c; if (body.length > 8e3) return res.writeHead(413).end(); }
      const f = new URLSearchParams(body);
      const n = f.get('next') || '/';
      try {
        const r = auth.localLogin(req, f.get('user'), f.get('password'));
        if (r.need2fa) { res.setHeader('set-cookie', r.cookies); return loginPage(res, { req, next: n, code: true }); }
        return go(/^\/(?!\/)/.test(n) ? n : '/', r.cookies);
      } catch (e) { return loginPage(res, { req, next: n, error: e.message }, 401); }
    }
    if (url.pathname === '/auth/local/2fa' && req.method === 'POST') {
      if (!sameOrigin(req)) return loginPage(res, { req, error: 'Wrong origin' }, 403);
      let body = ''; for await (const c of req) { body += c; if (body.length > 2e3) return res.writeHead(413).end(); }
      const f = new URLSearchParams(body);
      const n = f.get('next') || '/';
      try { return go(/^\/(?!\/)/.test(n) ? n : '/', auth.localLogin2fa(req, f.get('code')).cookies); } catch (e) { return loginPage(res, { req, next: n, code: !/again/.test(e.message), error: e.message }, 401); }
    }
    // My account (account.html): who am I, change my password, 2FA on and off. JSON, same site only.
    if (url.pathname.startsWith('/auth/account')) {
      const json = (code, o, cookies = []) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'set-cookie': cookies }); res.end(JSON.stringify(o)); };
      if (url.pathname === '/auth/account' && req.method === 'GET') {
        const s = auth.user(req), a = auth.myAccount(req);
        return json(200, { loginOn: auth.loginOn(), user: s ? { name: s.name, role: s.role, provider: s.provider } : null, local: !!a, twoFactor: !!a?.totp,
          manageUsers: s ? s.role === 'senior-it' : settingsAllowed(req) });
      }
      if (req.method !== 'POST' || req.headers['x-vit-account'] !== '1' || !sameOrigin(req)) return json(403, { error: 'Not allowed' });
      let body = ''; for await (const c of req) { body += c; if (body.length > 4e3) return json(413, { error: 'Too big' }); }
      let j = {}; try { j = JSON.parse(body || '{}'); } catch { return json(400, { error: 'Bad request' }); }
      try {
        if (url.pathname === '/auth/account/password') { const r = auth.changePassword(req, j.current, j.next); return json(200, { ok: true }, r.cookies); }
        if (url.pathname === '/auth/account/2fa/start') { const r = auth.start2fa(req); return json(200, { secret: r.secret, uri: r.uri, qr: qrSvg(r.uri) }, r.cookies); }
        if (url.pathname === '/auth/account/2fa/confirm') { const r = auth.confirm2fa(req, j.code); return json(200, { ok: true }, r.cookies); }
        if (url.pathname === '/auth/account/2fa/off') { auth.disable2fa(req, j.code); return json(200, { ok: true }); }
      } catch (e) { return json(400, { error: e.message }); }
      return json(404, { error: 'Not found' });
    }
    const m = url.pathname.match(/^\/auth\/(start|callback)\/([a-z]+)$/);
    if (m && m[1] === 'start') { const s = await auth.start(req, m[2], next); return go(s.location, [s.cookie]); }
    if (m && m[1] === 'callback') { const r = await auth.callback(req, m[2], url.searchParams); return go(r.location, r.cookies); }
  } catch (e) {
    return loginPage(res, { req, error: e.message }, 400);
  }
  res.writeHead(404).end('Not found');
}
const loopback = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress) && !req.headers['x-forwarded-for'] && !req.headers.forwarded;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  // the remote support helper signs in with its own device key, not an office login (office/devices.mjs)
  if (url.pathname.startsWith('/device/')) return handleDevice(req, res, url).catch((e) => { res.writeHead(e.code || 500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: e.message })); });
  if (url.pathname === '/login' || url.pathname.startsWith('/auth/')) return handleAuth(req, res, url).catch((e) => { res.writeHead(500).end(String(e.message)); });
  // with sign-in on, every page and API needs a session, and the person's role decides what opens.
  // The team's own status updates (/events, from this machine) don't sign in.
  if (auth.loginOn() && !(url.pathname === '/events' && loopback(req))) {
    req.vitUser = auth.user(req);
    const api = url.pathname.startsWith('/api/') || url.pathname.startsWith('/chat/api/') || url.pathname === '/events';
    if (!req.vitUser) {
      if (api) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: 'Sign in first' })); }
      res.writeHead(302, { location: `/login?next=${encodeURIComponent(url.pathname + url.search)}` }); return res.end();
    }
    if (req.vitUser.provider === 'local' && req.vitUser.role === 'senior-it' && !auth.myAccount(req)?.totp && !/^\/account(\.html|\.js)?$/.test(url.pathname)) {
      if (api) { res.writeHead(403, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: 'Turn on 2FA on My account first' })); }
      res.writeHead(302, { location: '/account' }); return res.end();
    }
    if (!allowed(req.vitUser.role, url.pathname)) {
      if (api) { res.writeHead(403, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: 'Your role does not open this' })); }
      res.writeHead(302, { location: req.vitUser.role === 'user' ? '/portal' : '/' }); return res.end();
    }
  }
  // the Ask IT portal: the test chat page, talking through the office
  if (url.pathname === '/portal') {
    let page = fs.readFileSync(path.join(root, 'chat', 'chat.html'), 'utf8').replace(/'\/api\//g, "'/chat/api/");
    // signed in: it's the real Ask IT page, and you are who you signed in as
    if (req.vitUser) {
      const me = esc(String(req.vitUser.email || req.vitUser.name).toLowerCase());
      page = page.replace(/<title>[^<]*/, () => '<title>Ask IT').replace(/<h1>[^<]*/, () => '<h1>Ask IT')
        .replace(/<label>You are <input[^>]*><\/label>/, () => `<span>${me} <input id="who" type="hidden" value="${me}"> <a href="/auth/logout">Sign out</a></span>`)
        .replace(/^.*localStorage\.getItem.*$/m, '').replace(/<p class="hint">[^<]*/, () => '<p class="hint">Replies from the IT team appear here.');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(page);
  }
  if (url.pathname === '/api/settings' || url.pathname.startsWith('/api/settings/')) return handleSettings(req, res, url).catch((e) => { res.writeHead(500).end(String(e.message)); });
  if (url.pathname === '/chat/api/messages' || url.pathname === '/chat/api/people' || url.pathname === '/chat/api/workflow' || url.pathname === '/chat/api/ask' || url.pathname === '/chat/api/demos' || url.pathname === '/chat/api/tasks' || (req.method === 'POST' && ['/chat/api/send', '/chat/api/demo'].includes(url.pathname))) return proxyChat(req, res, url);
  if (req.method === 'POST' && url.pathname === '/events') {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try {
        applyEvent(JSON.parse(body));
        res.writeHead(204).end();
      } catch (e) {
        res.writeHead(400).end(String(e.message));
      }
    });
    return;
  }
  if (url.pathname === '/api/sandbox/reset') { // senior IT: wipe the sandbox now (Settings and the office's sandbox chip)
    if (req.method !== 'POST' || req.headers['x-vit-office'] !== '1') return res.writeHead(405).end();
    if (!settingsAllowed(req)) return res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Only senior IT can reset the sandbox' }));
    if (!sandbox.info()) return res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'This copy is not a sandbox' }));
    const i = sandbox.wipe(`senior IT (${whoFrom(req) || 'office'})`);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, ...i, detail: 'Sandbox wiped. The team restarts with the demo company in about 30 seconds.' }));
    return afterSandboxWipe();
  }
  if (url.pathname === '/api/clear') {
    if (req.method !== 'POST' || req.headers['x-vit-office'] !== '1') return res.writeHead(405).end(); // the header keeps other websites out
    clearOffice();
    return res.writeHead(204).end();
  }
  if (url.pathname === '/api/state') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(state()));
  }
  if (url.pathname === '/api/stream') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(`event: version\ndata: ${PAGE_VERSION}\n\ndata: ${JSON.stringify(state())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  // three.js from node_modules, for the 3D office
  if (url.pathname.startsWith('/vendor/three/')) {
    const f = path.join(THREE_DIR, path.normalize(decodeURIComponent(url.pathname.slice('/vendor/three/'.length))).replace(/^(\.\.[/\\])+/, ''));
    if (!f.startsWith(THREE_DIR) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return res.writeHead(404).end('Not found');
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'max-age=86400' });
    return fs.createReadStream(f).pipe(res);
  }
  // first run: senior IT lands on the setup wizard until it is finished or skipped
  if (url.pathname === '/' && !url.searchParams.has('office') && settingsAllowed(req) && !settings.setupView().done) { res.writeHead(302, { location: '/setup' }); return res.end(); }
  const rel = url.pathname === '/setup' ? 'setup.html' : url.pathname === '/' || url.pathname === '/3d' ? '3d.html' : url.pathname === '/2d' ? 'index.html' : url.pathname === '/settings' ? 'settings.html' : url.pathname === '/account' ? 'account.html' : decodeURIComponent(url.pathname);
  const file = path.join(here, 'public', path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(path.join(here, 'public')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end('Not found');
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': file.includes(`${path.sep}models${path.sep}`) ? 'max-age=86400' : 'no-store' });
  fs.createReadStream(file).pipe(res);
});

server.listen(PORT, HOST, () => console.log(`Virtual IT Team office: http://${HOST}:${PORT}`));
sandbox.start({ onWiped: afterSandboxWipe }); // after everything above is defined: a wipe that is due at start restarts the team
