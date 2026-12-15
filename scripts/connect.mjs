#!/usr/bin/env node
// Connect your systems, role by role.
//   npm run connect                 walk through each role and paste in its keys
//   npm run connect -- --role network   just one role (dispatcher = Source of Truth, helpdesk, people, assets, endpoint, network, security)
//   npm run connect -- --status     what's connected for each role (never prints a key)
//   npm run connect -- --doc        rewrite CONNECTIONS-BY-ROLE.md from config/connections.json
//   npm run connect -- --add        add your own MCP server (any vendor, or one you built) for the roles you pick
//   npm run connect -- --tools <name>   ask a server for its tools and pick the read-only ones the agents may use
// Keys are saved in .env only (never in tickets, config or git). Vendor MCP servers are switched on in
// config/extra-mcp-servers.json, then the agents are reinstalled so each role gets only its own connections.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { agentAccess, toolsForLevel } from './access-levels.mjs';
import { saveCatalog } from './tool-apps.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------- .env helpers ----------
const unquote = (v) => { v = v.trim(); if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) return v.slice(1, -1).replace(/'\\''/g, "'"); return v.replace(/\s+#.*$/, ''); };
export function readEnv(text) {
  const out = {};
  for (const line of String(text || '').split('\n')) { const m = line.match(/^\s*([A-Z][A-Z0-9_]*)=(.*)$/); if (m) out[m[1]] = unquote(m[2]); }
  return out;
}
// the .env is loaded with `. ./.env`, so anything unusual is single-quoted
const shellValue = (v) => (v === '' || /^[A-Za-z0-9_@%+=:,./~-]+$/.test(v) ? v : `'${String(v).replace(/'/g, "'\\''")}'`);
export function updateEnv(text, updates) {
  const lines = String(text || '').split('\n');
  const done = new Set();
  const next = lines.map((line) => {
    const m = line.match(/^\s*([A-Z][A-Z0-9_]*)=/);
    if (m && m[1] in updates && !done.has(m[1])) { done.add(m[1]); return `${m[1]}=${shellValue(updates[m[1]])}`; }
    return line;
  });
  const missing = Object.keys(updates).filter((k) => !done.has(k));
  if (missing.length) {
    while (next.length && next[next.length - 1] === '') next.pop();
    next.push('', '# added by npm run connect', ...missing.map((k) => `${k}=${shellValue(updates[k])}`));
  }
  return next.join('\n').replace(/\n*$/, '\n');
}

// ---------- what each role uses ----------
export function loadConnections(dir = root) {
  return {
    roles: JSON.parse(fs.readFileSync(path.join(dir, 'config/connections.json'), 'utf8')).roles,
    extras: JSON.parse(fs.readFileSync(path.join(dir, 'config/extra-mcp-servers.json'), 'utf8')),
  };
}
const setupOf = (env) => (env.VIT_IDENTITY_PROVIDER || 'microsoft').toLowerCase();
// okta-microsoft (Okta + Microsoft 365) needs both the Okta and the Microsoft connections, but not Google.
const applies = (c, env) => !c.when || Object.entries(c.when).every(([k, v]) => (k === 'VIT_IDENTITY_PROVIDER' ? setupOf(env) === v || (setupOf(env) === 'okta-microsoft' && c.id !== 'google') : (env[k] || '').toLowerCase() === v));
const filled = (s) => !!s && (s.url ? !String(s.url).startsWith('REPLACE') : !!s.command && s.command !== 'REPLACE' && !(s.args || []).some((a) => String(a).startsWith('REPLACE')));
export function connStatus(c, env, extras) {
  if (!applies(c, env)) return 'not used';
  const vars = c.vars || [];
  const given = (k) => { const v = (env[k] || '').trim(); return v !== '' && !/yourcompany/i.test(v); }; // the .env.example placeholders don't count
  const have = vars.filter((v) => given(v.key)).length;
  if (c.kind === 'mcp') {
    const s = extras.servers?.[c.mcp];
    if (!s?.enabled) return 'off';
    if (!filled(s)) return 'needs URL/command';
    if (vars.some((v) => !v.optional && !given(v.key))) return 'on, keys missing';
    return Object.values(agentAccess(s)).some((l) => toolsForLevel(s, l).length) ? 'on' : 'on, no tools allowed yet';
  }
  if (c.kind === 'setting') return have ? 'set' : (vars.length ? 'defaults' : 'built in');
  const needed = vars.filter((v) => !v.optional);
  const haveNeeded = needed.filter((v) => given(v.key)).length;
  if (needed.length ? !haveNeeded : !have) return 'not set';
  if (haveNeeded < needed.length) return 'partly set';
  if (c.mode && env[c.mode.key] !== c.mode.live) return `keys in, ${c.mode.key} not live`;
  if (c.set && Object.entries(c.set).some(([k, v]) => env[k] !== v)) return `keys in, ${Object.keys(c.set)[0]} not ${Object.values(c.set)[0]}`;
  return 'connected';
}
const OK = new Set(['connected', 'on', 'set', 'built in', 'defaults', 'not used']);
export function statusLines(roles, env, extras) {
  const out = [];
  for (const r of roles) {
    out.push(`\n${r.name}  [${r.agents.join(', ')}]`);
    for (const c of r.connections) {
      const st = connStatus(c, env, extras);
      if (st === 'not used') continue;
      out.push(`  ${OK.has(st) ? '✓' : c.optional ? '·' : '✗'} ${c.name.padEnd(58)} ${st}`);
    }
  }
  return out;
}

// ---------- the list, as a document ----------
export function docMarkdown(roles, extras) {
  const L = ['# Connections by role', '',
    'Every connection the team uses, grouped by the role that uses it. Each agent only gets the connections for its own role.',
    'The Source of Truth (your Claude Code session, which dispatches the work) sees all of them and holds the record for tickets and people.', '',
    'Add them the easy way: `npm run connect` asks for each key, saves it in `.env`, switches the connection on and reinstalls the agents.',
    'Check what is connected with `npm run connect -- --status`. This file is made from `config/connections.json` (`npm run connect -- --doc`).', '',
    'Kinds: **token** = an API key or app for the built-in connector · **MCP** = the vendor\'s own MCP server · **webhook** = a URL and shared secret · **setting** = a value, no key.',
    'Everything is read-only for the agents unless the line says otherwise. Keys only ever go in `.env`.', ''];
  L.push('| Role | Agents | Connections |', '|---|---|---|');
  for (const r of roles) L.push(`| ${r.name} | ${r.agents.map((a) => `\`${a}\``).join(', ')} | ${r.connections.map((c) => c.name).join('; ')} |`);
  for (const r of roles) {
    L.push('', `## ${r.name}`, '', `Agents: ${r.agents.map((a) => `\`${a}\``).join(', ')}. ${r.summary}`, '');
    for (const c of r.connections) {
      const s = c.mcp ? extras.servers?.[c.mcp] : null;
      const tags = [c.kind === 'mcp' ? 'MCP' : c.kind, c.optional ? 'optional' : 'needed', c.when ? Object.entries(c.when).map(([k, v]) => (k === 'VIT_IDENTITY_PROVIDER' ? `only with ${v === 'okta' ? 'Okta + Google' : 'Microsoft 365'}` : `${k}=${v}`)).join(', ') : ''].filter(Boolean).join(' · ');
      L.push(`### ${c.name}`, '', `*${tags}*. ${c.for}`, '');
      if (c.vars?.length) { L.push('| In `.env` | What to paste |', '|---|---|'); for (const v of c.vars) L.push(`| \`${v.key}\` | ${v.label}${v.choices ? `: ${v.choices.map((o) => `\`${o.value}\` = ${o.label}`).join(', or ')}` : ''}${v.secret ? ' (secret)' : ''}${v.optional ? ' (optional)' : ''} |`); L.push(''); }
      if (c.mode) L.push(`Switch on: \`${c.mode.key}=${c.mode.live}\` (the connect script does this).`, '');
      if (s) L.push(`MCP server \`${c.mcp}\` in \`config/extra-mcp-servers.json\`${s.docs ? ` · docs: ${s.docs}` : ''}. Agents: ${Object.entries(agentAccess(s)).map(([a, l]) => `\`${a}\`${s.access ? ` (${l})` : ''}`).join(', ')}. ${s.access ? 'Each agent gets the tools for its level: Viewer reads, Editor also updates, Lead gets every listed tool (`npm run access`).' : s.allow === '*' ? 'All its tools (read-only scopes only).' : 'Only the tools listed in `allow`.'}`, '');
      if (c.getIt?.length) { L.push('Where to get it:'); c.getIt.forEach((g, i) => L.push(`${i + 1}. ${g}`)); L.push(''); }
    }
  }
  L.push('## Adding an MCP server that is not on this list', '',
    'Run `npm run connect -- --add`. Give it a name, the command that starts it (or its URL for a hosted server), the keys it needs and the roles that use it.',
    'It is added to `config/extra-mcp-servers.json` and to this list under those roles, its keys go in `.env`, and the server is asked for its tools:',
    'the read-only ones (get, list, search…) are suggested and only the ones you accept are given to the agents. `npm run connect -- --tools <name>` redoes that later,',
    'for example after signing in to a hosted server with `/mcp` in claude.', '');
  return L.join('\n');
}

// ---------- your own MCP servers (not on the list) ----------
export const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const keyName = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
// read-only looking tool names: get, list, search, read, show, describe, query, find, lookup, count, view, fetch, export
const READ = /(^|[_\-.])(get|list|search|read|show|describe|query|find|lookup|count|view|fetch|status|info|whoami|health)([_\-.]|$)|^(get|list|search|read|show|describe|query|find|lookup|count|view|fetch)[A-Z]/;
const WRITE = /(^|[_\-.])(create|update|delete|remove|set|add|post|put|patch|send|run|exec|execute|start|stop|restart|disable|enable|assign|unassign|approve|reset|lock|unlock|block|wipe|revoke|grant|write|upload|move|rename|close|reopen|invite|suspend|complete|cancel|submit|save|import|sync|trigger|apply|deploy|push)([_\-.]|$)|^(create|update|delete|remove|set|add|send|run|exec|start|stop|disable|enable|assign|approve|reset|lock|wipe|revoke|grant|write)[A-Z]/;
export const suggestReadOnly = (names) => names.filter((n) => READ.test(n) && !WRITE.test(n));
// fill ${VAR} and ${VAR:-default} the way Claude Code does in .mcp.json
export const expand = (v, env) => (typeof v === 'string' ? v.replace(/\$\{([A-Z0-9_]+)(?::-([^}]*))?\}/g, (_, k, d) => env[k] || d || '')
  : Array.isArray(v) ? v.map((x) => expand(x, env)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x, env)])) : v);

// Adds a server to config/extra-mcp-servers.json and a matching connection to config/connections.json.
// a = { name, vendor, purpose, command (full command line) | url, keys: [{key, value, secret, label}], header: {name, value}, roles: [role ids], oauth }
export function addServer(a, { roles, extras }) {
  const name = slug(a.name);
  if (!name) throw new Error('Give the server a name');
  if (!a.command && !a.url) throw new Error('Give the command that starts it, or its URL');
  const picked = roles.filter((r) => (a.roles || []).includes(r.id));
  if (!picked.length) throw new Error('Pick at least one role');
  const agents = [...new Set(picked.flatMap((r) => r.agents).filter((x) => x !== 'main'))];
  const keys = (a.keys || []).map((k) => ({ ...k, key: keyName(k.key) })).filter((k) => k.key);
  const server = { enabled: true, vendor: a.vendor || name, docs: a.docs || '', added: 'by you (npm run connect -- --add)' };
  if (a.url) {
    Object.assign(server, { url: a.url, headers: {} });
    if (a.header?.name && a.header?.value) server.headers[a.header.name] = a.header.value;
    else if (a.headers) Object.assign(server.headers, a.headers); // a vendor's own header names (e.g. x-api-key), values from Keys
    else if (keys.length && !a.oauth) server.headers.Authorization = `Bearer \${${keys[0].key}:-}`; // the usual way; a typed header wins
    if (a.oauth) server.auth = 'oauth: signs in through the browser (Settings > API keys & MCP servers > Sign in)';
    // a pre-registered OAuth client (e.g. Google): its ID and secret come from Keys; the secret goes to the keychain, never .mcp.json
    if (a.oauth && a.oauthClient) server.oauth = { clientId: `\${${a.oauthClient.id}}`, callbackPort: a.oauthClient.port, clientSecretKey: a.oauthClient.secret };
  } else {
    const [command, ...args] = String(a.command).trim().split(/\s+/);
    Object.assign(server, { command, args, env: { ...(a.env || {}), ...Object.fromEntries(keys.map((k) => [k.env || k.key, `\${${k.key}:-}`])) } });
  }
  Object.assign(server, { agents, allow: a.allow || [] }); // a quick add can start with a known read-only list
  const servers = { ...extras.servers };
  if (servers[name] && !servers[name].added) throw new Error(`"${name}" is already on the list; pick another name or switch that one on with npm run connect`);
  servers[name] = server;
  const conn = { id: `${name}-mcp`, name: `${a.vendor || name} MCP server (added by you)`, kind: 'mcp', mcp: name, optional: true,
    for: a.purpose || `Your own MCP server for ${picked.map((r) => r.name.split(' (')[0]).join(', ')}.`,
    vars: keys.map((k) => ({ key: k.key, label: k.label || k.key, ...(k.secret ? { secret: true } : {}) })),
    getIt: [a.url ? (a.oauth ? 'Hosted server that signs in through the browser: start claude and run /mcp once.' : 'Hosted server; its key is sent as a header.') : `Starts with: ${a.command}`, 'Only the read-only tools in its allow list are given to the agents (npm run connect -- --tools ' + name + ').'] };
  const newRoles = roles.map((r) => (a.roles.includes(r.id)
    ? { ...r, connections: [...r.connections.filter((c) => c.mcp !== name), conn] }
    : { ...r, connections: r.connections.filter((c) => c.mcp !== name) }));
  return { name, server, roles: newRoles, extras: { ...extras, servers }, envUpdates: Object.fromEntries(keys.filter((k) => k.value !== undefined && k.value !== '').map((k) => [k.key, k.value])) };
}

// Starts (or calls) the server and asks it for its tools. Not possible for servers that need a browser sign-in first.
export async function listTools(server, env, { timeoutMs = 25000, cwd = root } = {}) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const s = expand(server, env);
  let transport;
  if (s.url) {
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
    transport = new StreamableHTTPClientTransport(new URL(s.url), { requestInit: { headers: s.headers || {} } });
  } else {
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    transport = new StdioClientTransport({ command: s.command, args: s.args || [], env: { ...process.env, ...env, ...(s.env || {}) }, cwd, stderr: 'ignore' });
  }
  const client = new Client({ name: 'vit-connect', version: '1.0.0' });
  let timer;
  try {
    const run = (async () => { await client.connect(transport); const all = []; let cursor; do { const pg = await client.listTools(cursor ? { cursor } : undefined); all.push(...pg.tools); cursor = pg.nextCursor; } while (cursor); return all.map((t) => ({ name: t.name, tokens: Math.round(JSON.stringify(t).length / 3), readOnly: t.annotations?.readOnlyHint === true, destructive: t.annotations?.destructiveHint === true, description: (t.description || '').split('\n')[0].slice(0, 90) })); })();
    return await Promise.race([run, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timed out')), timeoutMs); })]);
  } finally { clearTimeout(timer); try { await client.close(); } catch {} }
}
export function pickReadOnly(tools) {
  return tools.filter((t) => !t.destructive && (t.readOnly || suggestReadOnly([t.name]).length)).map((t) => t.name);
}

async function toolsFlow(name, ctx) {
  const s = ctx.extras.servers[name];
  if (!s) { console.log(`No MCP server "${name}" in config/extra-mcp-servers.json`); return false; }
  if (s.auth && /oauth|sso/i.test(s.auth)) console.log('(If it needs a browser sign-in, this may fail; then start claude, run /mcp to sign in, and ask Claude to list its tools.)');
  console.log(`Asking ${name} for its tools…`);
  let tools;
  try { tools = await listTools(s, { ...ctx.env, ...ctx.updates }); } catch (e) { console.log(`Could not list its tools (${e.message}). Add the read-only names to allow for ${name} in config/extra-mcp-servers.json by hand.`); return false; }
  try { saveCatalog(root, name, tools, s.url || [s.command, ...(s.args || [])].join(' ')); } catch { /* sizes are a nice-to-have */ }
  const safe = pickReadOnly(tools);
  console.log(`\n${tools.length} tool(s). Read-only ones are marked ✓ and suggested:`);
  for (const t of tools) console.log(`  ${safe.includes(t.name) ? '✓' : ' '} ${t.name}${t.description ? `  ${t.description}` : ''}`);
  const ans = await ctx.ask(`\nGive the agents (${Object.keys(agentAccess(s)).join(', ')}) the ✓ tools${s.access ? ' as their Viewer (read-only) level' : ''}? [Y/n, or type the names you want, comma separated] `);
  const chosen = !ans || /^y/i.test(ans) ? safe : /^n/i.test(ans) ? [] : ans.split(',').map((x) => x.trim()).filter((x) => tools.some((t) => t.name === x));
  if (s.access) s.tools = { ...(s.tools || {}), viewer: chosen }; else s.allow = chosen;
  ctx.extrasChanged = true;
  console.log(`${name}: ${chosen.length} tool(s) allowed.`);
  return true;
}

async function addFlow(ctx) {
  const { ask } = ctx;
  console.log('\nAdd your own MCP server. It joins the list for the roles you pick, and those agents get only its read-only tools.');
  const name = slug(await ask('Short name (letters and dashes, e.g. snipe-it): '));
  if (!name) return console.log('Cancelled.');
  const vendor = (await ask('What is it (shown in the list, e.g. Snipe-IT asset register): ')) || name;
  const purpose = await ask('What will the agents use it for (one line, optional): ');
  const hosted = /^h/i.test(await ask('Does it run here (a command) or is it hosted (a URL)? [c/h] '));
  const a = { name, vendor, purpose, keys: [], roles: [] };
  if (hosted) {
    a.url = await ask('Its MCP URL (https://…): ');
    a.oauth = /^y/i.test(await ask('Does it sign in through the browser (OAuth)? [y/N] '));
  } else a.command = await ask('The command that starts it (e.g. npx -y snipeit-mcp-server, or uvx some-mcp): ');
  for (;;) {
    const k = keyName(await ask(`Key it needs, as an .env name (e.g. ${keyName(name)}_API_KEY), or Enter when done: `));
    if (!k) break;
    const label = (await ask('  What is it (e.g. API key from Settings > API): ')) || k;
    const secret = !/^n/i.test(await ask('  Is it a secret? [Y/n] '));
    const value = await ask(`  ${k} value (Enter to fill it in later): `, { secret });
    const env = a.url ? undefined : keyName((await ask(`  Name the server expects it under [${k}]: `)) || k);
    a.keys.push({ key: k, label, secret, value, env });
  }
  if (a.url && a.keys.length && !a.oauth) {
    const hn = (await ask('Header the key is sent in [Authorization]: ')) || 'Authorization';
    const def = hn.toLowerCase() === 'authorization' ? `Bearer \${${a.keys[0].key}:-}` : `\${${a.keys[0].key}:-}`;
    a.header = { name: hn, value: (await ask(`Header value [${def}]: `)) || def };
  }
  console.log('\nWhich roles use it?'); ctx.roles.forEach((r, i) => console.log(`  ${i + 1}. ${r.name}`));
  const pick = (await ask('Numbers, comma separated (e.g. 4 or 2,7): ')).split(/[ ,]+/).map((n) => ctx.roles[Number(n) - 1]?.id).filter(Boolean);
  a.roles = pick;
  let res;
  try { res = addServer(a, { roles: ctx.roles, extras: ctx.extras }); } catch (e) { return console.log(`Not added: ${e.message}`); }
  ctx.roles = res.roles; ctx.extras.servers = res.extras.servers; Object.assign(ctx.updates, res.envUpdates);
  ctx.extrasChanged = true; ctx.rolesChanged = true;
  console.log(`\nAdded ${vendor} as "${res.name}" for ${res.server.agents.join(', ') || 'the Source of Truth only'}.`);
  if (!a.oauth) await toolsFlow(res.name, ctx);
  else console.log(`It signs in through the browser: start claude, run /mcp, then run npm run connect -- --tools ${res.name} (or ask Claude to list its tools).`);
}

// ---------- asking ----------
function makeAsk() {
  const tty = !!process.stdin.isTTY;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: tty });
  let muted = false;
  // typed secrets show as * on screen
  rl._writeToOutput = (s) => { if (!muted) rl.output.write(s); else if (s.includes('\n') || s.includes('\r')) rl.output.write('\n'); else if (!s.startsWith('\x1b')) rl.output.write('*'.repeat(s.length)); };
  const queue = [], waiting = [];
  let ended = false;
  rl.on('line', (l) => (waiting.length ? waiting.shift()(l) : queue.push(l)));
  rl.on('close', () => { ended = true; while (waiting.length) waiting.shift()(''); });
  const ask = (q, { secret = false } = {}) => new Promise((res) => {
    process.stdout.write(q);
    const done = (a) => { muted = false; if (secret && tty) process.stdout.write('\n'); else if (!tty) process.stdout.write('\n'); res(String(a).trim()); };
    muted = secret && tty;
    if (queue.length) done(queue.shift()); else if (ended) done(''); else waiting.push(done);
  });
  return { ask, close: () => rl.close() };
}
const show = (v, secret) => (!v ? 'empty' : secret ? `set (${v.length} characters)` : v);

async function walkRole(r, ctx) {
  const { ask, env, updates, extras } = ctx;
  const cur = () => ({ ...env, ...updates });
  console.log(`\n=== ${r.name} ===\n${r.summary}\nAgents: ${r.agents.join(', ')}`);
  for (const c of r.connections) {
    if (!applies(c, cur())) continue;
    const st = connStatus(c, cur(), extras);
    console.log(`\n--- ${c.name}  (${st})\n${c.for}`);
    if (!c.vars?.length && c.kind !== 'mcp') { for (const g of c.getIt || []) console.log(`  • ${g}`); continue; }
    if (c.ask !== 'always') { // a choice everything else depends on (the identity provider) is always asked
      const a = (await ask(`Set this up now? [y/N, q to stop] `)).toLowerCase();
      if (a === 'q') return false;
      if (a !== 'y') continue;
    }
    for (const g of c.getIt || []) console.log(`  • ${g}`);
    for (const v of c.vars || []) {
      const now = cur()[v.key] || '';
      if (v.choices) {
        const def = v.choices.find((o) => o.value === (now || v.choices[0].value)) || v.choices[0];
        console.log(`  ${v.label}:`); v.choices.forEach((o, i) => console.log(`    ${i + 1}. ${o.label}${o === def ? '  (current)' : ''}`));
        const ans = (await ask(`  Pick 1-${v.choices.length} [${v.choices.indexOf(def) + 1}]: `)).toLowerCase();
        const pick = v.choices[Number(ans) - 1] || v.choices.find((o) => o.value === ans) || def;
        if (pick.value !== now) updates[v.key] = pick.value;
        console.log(`  Using ${pick.label}.`);
        continue;
      }
      const ans = await ask(`  ${v.label}\n  ${v.key} [${show(now, v.secret)}] (Enter keeps it, - clears it): `, { secret: v.secret });
      if (ans === '-') updates[v.key] = ''; else if (ans) updates[v.key] = ans;
    }
    if (c.set) Object.assign(updates, c.set);
    if (c.mode && cur()[c.mode.key] !== c.mode.live) {
      const go = (await ask(`  Switch ${c.name} from simulated to live (${c.mode.key}=${c.mode.live})? [Y/n] `)).toLowerCase();
      if (go !== 'n') updates[c.mode.key] = c.mode.live;
    }
    if (c.kind === 'mcp') {
      const s = extras.servers[c.mcp];
      if (!filled(s)) {
        if (s.url !== undefined || c.url) { const u = await ask(`  MCP server URL${s.docs ? ` (see ${s.docs})` : ''}: `); if (u) s.url = u; }
        else { const cmd = await ask(`  Command that starts it, e.g. npx -y some-mcp-server${s.docs ? ` (see ${s.docs})` : ''}: `); if (cmd) { const [h, ...rest] = cmd.split(/\s+/); s.command = h; s.args = rest; } }
      }
      if (!filled(s)) { console.log('  Left off: it still needs its URL or command.'); continue; }
      s.enabled = true; ctx.extrasChanged = true;
      if (!Object.values(agentAccess(s)).some((l) => toolsForLevel(s, l).length)) console.log(`  On. Next: start claude, ask "list the ${c.mcp} MCP tools", and copy the read-only ones into allow for ${c.mcp} in config/extra-mcp-servers.json. Until then no agent can use it.`);
      if (s.auth && /oauth|sso/i.test(s.auth)) console.log('  Sign in once: start claude and run /mcp.');
    }
  }
  return true;
}

async function main(argv) {
  const { roles, extras } = loadConnections();
  const envPath = path.join(root, '.env');
  if (argv.includes('--doc')) { fs.writeFileSync(path.join(root, 'CONNECTIONS-BY-ROLE.md'), docMarkdown(roles, extras)); console.log('Wrote CONNECTIONS-BY-ROLE.md'); return; }
  if (argv.includes('--status')) {
    const env = readEnv(fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : ''); console.log(statusLines(roles, env, extras).join('\n')); console.log('\n✓ ready  ✗ needed but not set  · optional, not set'); return; }
  if (!fs.existsSync(envPath)) { fs.copyFileSync(path.join(root, '.env.example'), envPath); console.log('Created .env from .env.example'); }
  try { fs.chmodSync(envPath, 0o600); } catch {}
  const env = readEnv(fs.readFileSync(envPath, 'utf8'));
  if (argv.includes('--add') || argv.includes('--tools')) {
    const { ask, close } = makeAsk();
    const ctx = { ask, env, updates: {}, extras, roles, extrasChanged: false, rolesChanged: false };
    try { if (argv.includes('--add')) await addFlow(ctx); else await toolsFlow(argv[argv.indexOf('--tools') + 1], ctx); } finally { close(); }
    return finish(ctx, envPath, ctx.roles);
  }
  const want = argv[argv.indexOf('--role') + 1];
  const list = argv.includes('--role') ? roles.filter((r) => r.id === want) : roles;
  if (!list.length) { console.log(`No role "${want}". Roles: ${roles.map((r) => r.id).join(', ')}`); process.exitCode = 1; return; }
  console.log('Connect your systems, role by role. Keys are saved in .env only. Press Enter to skip anything.');
  console.log(statusLines(list, env, extras).join('\n'));
  const { ask, close } = makeAsk();
  const ctx = { ask, env, updates: {}, extras, roles, extrasChanged: false };
  try { for (const r of list) if (!(await walkRole(r, ctx))) break; } finally { close(); }
  await finish(ctx, envPath, list);
}

async function finish(ctx, envPath, list) {
  const changed = Object.keys(ctx.updates).length;
  if (changed) fs.writeFileSync(envPath, updateEnv(fs.readFileSync(envPath, 'utf8'), ctx.updates), { mode: 0o600 });
  if (ctx.extrasChanged) fs.writeFileSync(path.join(root, 'config/extra-mcp-servers.json'), JSON.stringify(ctx.extras, null, 2) + '\n');
  if (ctx.rolesChanged) {
    const file = path.join(root, 'config/connections.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), roles: ctx.roles }, null, 2) + '\n');
  }
  if (ctx.extrasChanged || ctx.rolesChanged) fs.writeFileSync(path.join(root, 'CONNECTIONS-BY-ROLE.md'), docMarkdown(ctx.roles || list, ctx.extras));
  console.log(`\nSaved ${changed} value(s) in .env${ctx.extrasChanged ? ', updated config/extra-mcp-servers.json and CONNECTIONS-BY-ROLE.md' : ''}.`);
  if (changed || ctx.extrasChanged) {
    const r = spawnSync(process.execPath, [path.join(root, 'scripts/install-claude-config.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, ...readEnv(fs.readFileSync(envPath, 'utf8')) } });
    if (r.status !== 0) console.log('Could not reinstall the agents; run npm run install-config.');
  }
  console.log(statusLines(list, readEnv(fs.readFileSync(envPath, 'utf8')), ctx.extras).join('\n'));
  console.log('\nRestart claude and npm run listen with the new .env:  set -a; . ./.env; set +a');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exitCode = 1; });
