import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readEnv, updateEnv, loadConnections, connStatus, statusLines, docMarkdown, addServer, suggestReadOnly, pickReadOnly, expand, listTools } from '../scripts/connect.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { roles, extras } = loadConnections(root);
const all = roles.flatMap((r) => r.connections);

test('every role, agent, key and MCP server in the list really exists', () => {
  const agents = fs.readdirSync(path.join(root, 'claude-config/dot-claude/agents')).map((f) => f.replace(/\.md$/, ''));
  const covered = new Set(roles.flatMap((r) => r.agents));
  for (const a of agents) assert.ok(covered.has(a), `${a} has no role in config/connections.json`);
  const example = readEnv(fs.readFileSync(path.join(root, '.env.example'), 'utf8'));
  for (const c of all) {
    for (const v of c.vars || []) assert.ok(v.key in example, `${v.key} (${c.name}) is missing from .env.example`);
    if (c.mode) assert.ok(c.mode.key in example, c.mode.key);
    if (c.kind === 'mcp') assert.ok(extras.servers[c.mcp], `MCP server ${c.mcp} is not in config/extra-mcp-servers.json`);
  }
  for (const [name, s] of Object.entries(extras.servers)) {
    for (const a of [...(s.agents || []), ...Object.keys(s.access || {})]) assert.ok(agents.includes(a), `${name} names unknown agent ${a}`);
    if (s.access) {
      for (const l of Object.values(s.access)) assert.ok(['viewer', 'editor', 'lead'].includes(l), `${name}: unknown level ${l}`);
      for (const [l, t] of Object.entries(s.tools || {})) assert.ok(t === '*' || Array.isArray(t), `${name}: tools.${l} must be a list or "*"`);
      assert.ok(!s.agents && !s.allow, `${name}: use access + tools or agents + allow, not both`);
    } else assert.ok(s.allow === '*' || Array.isArray(s.allow), `${name}: allow must be a list or "*"`);
    for (const m of JSON.stringify(s).matchAll(/\$\{([A-Z0-9_]+)/g)) assert.ok(m[1] in example, `${name} uses ${m[1]}, missing from .env.example`);
  }
  // only servers that are read-only by their own scopes (Okta, Google Workspace with --read-only) get every tool
  assert.deepEqual(Object.entries(extras.servers).filter(([, s]) => s.allow === '*').map(([n]) => n), ['okta', 'google-workspace']);
  assert.ok(extras.servers['google-workspace'].args.includes('--read-only'));
  assert.match(extras.servers.okta.env.OKTA_SCOPES, /^(okta\.\w+\.read ?)+$/);
});

test('.env updates keep comments and order, and quote what the shell would break on', () => {
  const before = '# Jira\nJIRA_EMAIL=\nJIRA_API_TOKEN=old # note\n\n# Jamf\nJAMF_MODE=mock\n';
  const after = updateEnv(before, { JIRA_API_TOKEN: 'abc$1 x', JAMF_MODE: 'live', NEW_ONE: "it's" });
  assert.match(after, /^# Jira\nJIRA_EMAIL=\nJIRA_API_TOKEN='abc\$1 x'\n\n# Jamf\nJAMF_MODE=live\n\n# added by npm run connect\nNEW_ONE='it'\\''s'\n$/);
  const back = readEnv(after);
  assert.equal(back.JIRA_API_TOKEN, 'abc$1 x'); assert.equal(back.NEW_ONE, "it's"); assert.equal(back.JIRA_EMAIL, '');
  assert.equal(readEnv('X=old # note').X, 'old');
});

test('status per connection, and keys are never printed', () => {
  const jamf = all.find((c) => c.id === 'jamf'), m365 = all.find((c) => c.id === 'm365'), okta = all.find((c) => c.id === 'okta');
  const secret = 'super-secret-value-123';
  assert.equal(connStatus(jamf, {}, extras), 'not set');
  assert.equal(connStatus(jamf, { JAMF_URL: 'https://x.jamfcloud.com' }, extras), 'partly set');
  assert.equal(connStatus(jamf, { JAMF_URL: 'u', JAMF_CLIENT_ID: 'i', JAMF_CLIENT_SECRET: secret }, extras), 'keys in, JAMF_MODE not live');
  assert.equal(connStatus(jamf, { JAMF_URL: 'u', JAMF_CLIENT_ID: 'i', JAMF_CLIENT_SECRET: secret, JAMF_MODE: 'live' }, extras), 'connected');
  assert.equal(connStatus(okta, {}, extras), 'not used'); // Microsoft is the default identity setup
  assert.equal(connStatus(m365, { VIT_IDENTITY_PROVIDER: 'okta' }, extras), 'not used');
  const unifi = all.find((c) => c.id === 'unifi');
  assert.equal(connStatus(unifi, { UNIFI_LOCAL_API_KEY: 'k', UNIFI_MODE: 'live' }, extras), 'connected'); // either UniFi key will do
  const okm = all.find((c) => c.id === 'okta-mcp');
  const on = { ...extras, servers: { ...extras.servers, okta: { ...extras.servers.okta, enabled: true } } };
  assert.equal(connStatus(okm, { VIT_IDENTITY_PROVIDER: 'okta' }, extras), 'off');
  assert.equal(connStatus(okm, { VIT_IDENTITY_PROVIDER: 'okta' }, on), 'on, keys missing');
  assert.equal(connStatus(okm, { VIT_IDENTITY_PROVIDER: 'okta', OKTA_MCP_CLIENT_ID: 'c' }, on), 'on'); // private key optional (browser sign-in)
  const fb = all.find((c) => c.id === 'firstbase-mcp');
  assert.equal(connStatus(fb, {}, { servers: { firstbase: { ...extras.servers.firstbase, enabled: true } } }), 'needs URL/command');
  const text = statusLines(roles, { JAMF_CLIENT_SECRET: secret, JIRA_API_TOKEN: secret, AZURE_CLIENT_SECRET: secret }, extras).join('\n');
  assert.ok(!text.includes(secret));
  for (const r of roles) assert.ok(text.includes(r.name));
});

test('the list document covers every role, connection and key', () => {
  const md = docMarkdown(roles, extras);
  for (const r of roles) assert.ok(md.includes(`## ${r.name}`));
  for (const c of all) { assert.ok(md.includes(`### ${c.name}`), c.name); for (const v of c.vars || []) assert.ok(md.includes('`' + v.key + '`'), v.key); }
  assert.equal(fs.readFileSync(path.join(root, 'CONNECTIONS-BY-ROLE.md'), 'utf8'), md, 'CONNECTIONS-BY-ROLE.md is out of date: run npm run connect -- --doc');
});

test('the .env.example placeholders do not count as connected', () => {
  const jira = roles.flatMap((r) => r.connections).find((c) => c.id === 'jira');
  const example = readEnv(fs.readFileSync(path.join(root, '.env.example'), 'utf8'));
  assert.equal(connStatus(jira, example, extras), 'not set');
});

test('add your own MCP server: local command, for the roles you pick', () => {
  const res = addServer({ name: 'Snipe IT', vendor: 'Snipe-IT asset register', command: 'npx -y snipeit-mcp --read-only', roles: ['assets', 'endpoint'],
    keys: [{ key: 'snipeit api key', label: 'API key', secret: true, value: 'k-123', env: 'SNIPEIT_TOKEN' }] }, { roles, extras });
  assert.equal(res.name, 'snipe-it');
  assert.deepEqual(res.server.agents, ['it-asset-manager', 'endpoint-engineer']);
  assert.deepEqual([res.server.command, res.server.args], ['npx', ['-y', 'snipeit-mcp', '--read-only']]);
  assert.deepEqual(res.server.env, { SNIPEIT_TOKEN: '${SNIPEIT_API_KEY:-}' }); // the key only lives in .env
  assert.deepEqual(res.server.allow, []); assert.equal(res.server.enabled, true);
  assert.deepEqual(res.envUpdates, { SNIPEIT_API_KEY: 'k-123' });
  assert.ok(!JSON.stringify(res.extras).includes('k-123') && !JSON.stringify(res.roles).includes('k-123'));
  const conn = res.roles.find((r) => r.id === 'assets').connections.at(-1);
  assert.deepEqual([conn.kind, conn.mcp, conn.vars[0].key, conn.vars[0].secret], ['mcp', 'snipe-it', 'SNIPEIT_API_KEY', true]);
  assert.ok(res.roles.find((r) => r.id === 'endpoint').connections.some((c) => c.mcp === 'snipe-it'));
  assert.ok(!res.roles.find((r) => r.id === 'network').connections.some((c) => c.mcp === 'snipe-it'));
  assert.match(docMarkdown(res.roles, res.extras), /### Snipe-IT asset register MCP server \(added by you\)/);
  // moving it to other roles replaces it, adding it twice doesn't duplicate it
  const again = addServer({ name: 'snipe-it', command: 'npx -y snipeit-mcp', roles: ['security'] }, { roles: res.roles, extras: res.extras });
  assert.ok(!again.roles.find((r) => r.id === 'assets').connections.some((c) => c.mcp === 'snipe-it'));
  assert.equal(again.roles.find((r) => r.id === 'security').connections.filter((c) => c.mcp === 'snipe-it').length, 1);
  // can't overwrite one of the built-in list, and needs a role and a command or URL
  assert.throws(() => addServer({ name: 'okta', command: 'x', roles: ['helpdesk'] }, { roles, extras }), /already on the list/);
  assert.throws(() => addServer({ name: 'x', command: 'x', roles: [] }, { roles, extras }), /role/);
  assert.throws(() => addServer({ name: 'x', roles: ['assets'] }, { roles, extras }), /command/);
});

test('add your own MCP server: hosted, key sent as a header', () => {
  const res = addServer({ name: 'acme', url: 'https://mcp.acme.example/mcp', roles: ['security'], keys: [{ key: 'ACME_TOKEN', secret: true }], header: { name: 'Authorization', value: 'Bearer ${ACME_TOKEN:-}' } }, { roles, extras });
  assert.deepEqual([res.server.url, res.server.headers], ['https://mcp.acme.example/mcp', { Authorization: 'Bearer ${ACME_TOKEN:-}' }]);
  assert.deepEqual(res.server.agents, ['security-analyst', 'security-engineer', 'head-of-security']);
  assert.deepEqual(res.envUpdates, {});
  assert.deepEqual(expand(res.server.headers, { ACME_TOKEN: 't' }), { Authorization: 'Bearer t' });
  assert.equal(expand('https://${SUB:-yourcompany}.x.com', {}), 'https://yourcompany.x.com');
});

test('only read-only looking tools are suggested', () => {
  assert.deepEqual(suggestReadOnly(['list_assets', 'get_asset', 'search_users', 'getUser', 'create_asset', 'delete_user', 'update_ticket', 'checkout_asset', 'list_and_delete', 'run_query', 'asset_status']),
    ['list_assets', 'get_asset', 'search_users', 'getUser', 'asset_status']);
  assert.deepEqual(pickReadOnly([{ name: 'audit', readOnly: true }, { name: 'get_x', destructive: true }, { name: 'list_y' }, { name: 'sync' }]), ['audit', 'list_y']);
});

test('asks a real MCP server for its tools (our own service desk server)', async (t) => {
  try { await import('@modelcontextprotocol/sdk/client/index.js'); } catch { return t.skip('MCP SDK not installed (npm install)'); }
  const dir = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'vit-conn-'));
  const tools = await listTools({ command: 'node', args: [path.join(root, 'mcp/servicedesk/server.mjs')], env: { SERVICEDESK_DATA_DIR: dir } }, {});
  const names = tools.map((x) => x.name);
  assert.ok(names.includes('servicedesk_search') && names.includes('servicedesk_update_ticket'));
  const safe = pickReadOnly(tools);
  assert.ok(safe.includes('servicedesk_search') && safe.includes('servicedesk_get_ticket'));
  assert.ok(!safe.some((n) => /update|create|add|complete|start/.test(n)), safe.join(','));
});
