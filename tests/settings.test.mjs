import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSettings, settingsAllowed, whoFrom, RULES } from '../office/settings.mjs';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { readEnv } from '../scripts/connect.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET_VALUE = 'sk-test-DO-NOT-ECHO-1234567890';

// a throwaway copy of the team's config, so the tests never touch the real files
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-settings-'));
  for (const rel of ['config', 'claude-config/dot-claude/agents']) fs.cpSync(path.join(repo, rel), path.join(root, rel), { recursive: true });
  for (const rel of ['claude-config/mcp.json', 'CLAUDE.md', '.env.example']) fs.copyFileSync(path.join(repo, rel), path.join(root, rel));
  fs.writeFileSync(path.join(root, '.env'), `VIT_AI_PROVIDER=claude\nOPENAI_API_KEY=${SECRET_VALUE}\nVIT_ADMIN_PASSWORD_HASH='$2a$14$abc'\nM365_ALLOW_ACCOUNT_DISABLE=false\n`);
  const dataDir = path.join(root, 'data');
  const sd = createLocalBackend({ dataDir, kbDir: path.join(root, 'kb') });
  let installs = 0;
  const s = createSettings({ root, sd, install: () => { installs += 1; return { ok: true, output: 'installed' }; } });
  return { root, sd, s, installs: () => installs, env: () => readEnv(fs.readFileSync(path.join(root, '.env'), 'utf8')) };
}
const backups = (root) => { const d = path.join(root, 'data/settings-backups'); return fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }).map(String) : []; };
const audit = (root) => fs.readFileSync(path.join(root, 'data/settings-audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('the view lists agents, servers, rules and keys, and never carries a secret value', () => {
  const { s } = fixture();
  const v = s.view();
  assert.ok(v.agents.length > 3 && v.agents.every((a) => a.name && typeof a.body === 'string'));
  assert.ok(v.servers.length && v.servers.every((x) => x.builtIn || ['remote', 'microsoft', 'jsm'].includes(x.name)), 'no ready-made vendor servers: people add their own');
  assert.equal(v.rules.length, RULES.length);
  const key = v.keys.find((k) => k.key === 'OPENAI_API_KEY');
  assert.deepEqual(Object.keys(key).sort(), ['for', 'group', 'help', 'key', 'set']);
  assert.equal(key.group, 'ai');
  assert.ok(!v.keys.some((k) => ['JIRA_API_TOKEN', 'AZURE_CLIENT_SECRET', 'OKTA_MCP_PRIVATE_KEY'].includes(k.key)), 'only the AI sign-in and your own keys are listed');
  assert.ok(!v.keys.some((k) => k.group === 'server'), 'servers that are off and have no key saved add nothing to the Keys page');
  assert.ok(v.keys.every((k) => ['ai', 'custom', 'server'].includes(k.group)));
  assert.equal(key.set, true);
  assert.ok(!v.keys.some((k) => k.key === 'VIT_ADMIN_PASSWORD_HASH'), 'the office login hash is not a key here');
  assert.ok(!JSON.stringify(v).includes(SECRET_VALUE));
  assert.ok(!JSON.stringify(v).includes('$2a$14$abc'));
});

test('saving a role backs it up, reinstalls the agents and logs who did it on the change record', () => {
  const { root, s, sd, installs } = fixture();
  const name = s.view().agents[0].name;
  const before = fs.readFileSync(path.join(root, `claude-config/dot-claude/agents/${name}.md`), 'utf8');
  const r = s.saveAgent(name, { description: 'Handles the test queue', model: 'sonnet', body: 'You are a test agent. Do only what the ticket asks and nothing else.' }, 'admin');
  const after = fs.readFileSync(path.join(root, `claude-config/dot-claude/agents/${name}.md`), 'utf8');
  assert.match(after, /^---\n[\s\S]*description: Handles the test queue[\s\S]*model: sonnet[\s\S]*\n---\n/);
  assert.match(after, /You are a test agent/);
  assert.match(after, /^name: /m, 'the rest of the header (name, tools) is kept');
  assert.equal(installs(), 1);
  const saved = backups(root).find((f) => f.endsWith(`${name}.md`));
  assert.ok(saved, 'old role backed up');
  assert.equal(fs.readFileSync(path.join(root, 'data/settings-backups', saved), 'utf8'), before);
  assert.equal(audit(root).at(-1).by, 'admin');
  const t = sd.getTicket(r.ticket);
  assert.equal(t.status, 'closed');
  assert.ok(t.comments.some((c) => c.body.includes(`admin: updated the ${name} role`) && c.visibility === 'internal'));
  // the second change goes on the same change record
  const r2 = s.saveTeamRules(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8') + '\n- Test rule added from Settings.\n', 'admin');
  assert.equal(r2.ticket, r.ticket);
  assert.match(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8'), /Test rule added from Settings/);
});

test('bad input is refused and changes nothing', () => {
  const { root, s } = fixture();
  assert.throws(() => s.saveAgent('../../etc/passwd', { body: 'x'.repeat(40) }, 'admin'), /No agent/);
  assert.throws(() => s.saveAgent(s.view().agents[0].name, { body: 'short' }, 'admin'), /empty/);
  assert.throws(() => s.saveTeamRules('', 'admin'), /empty/);
  assert.throws(() => s.setRule('PATH', '/tmp', 'admin'), /can't be changed/);
  assert.throws(() => s.setRule('VIT_LISTEN_MAX_PARALLEL', '3; rm -rf /', 'admin'), /whole number/);
  assert.throws(() => s.setRule('VIT_SIMULATE', 'maybe', 'admin'), /pick one/);
  assert.throws(() => s.setAi({ provider: 'skynet' }, 'admin'), /Provider must be/);
  assert.throws(() => s.setAi({ provider: 'openai', baseUrl: 'file:///etc' }, 'admin'), /base URL/);
  assert.throws(() => s.setKey('VIT_ADMIN_PASSWORD_HASH', 'x', 'admin'), /can't be set|isn't a key/);
  assert.throws(() => s.setKey('PATH', 'x', 'admin'), /isn't a key/);
  assert.throws(() => s.setKey('OPENAI_API_KEY', 'a\nEVIL=1', 'admin'), /one line/);
  assert.throws(() => s.removeServer('nope', 'admin'));
  assert.equal(backups(root).length, 0);
});

test('guard rails and the AI engine are written to .env (mode 600) without losing other values', () => {
  const { root, s, env } = fixture();
  const r = s.setRule('M365_ALLOW_ACCOUNT_DISABLE', 'true', 'admin');
  assert.equal(r.restart, false);
  assert.equal(env().M365_ALLOW_ACCOUNT_DISABLE, 'true');
  assert.equal(s.setRule('VIT_LISTEN_INTERVAL_SEC', '30', 'admin').restart, true);
  const ai = s.setAi({ provider: 'gemini', model: 'gemini-2.5-pro' }, 'admin');
  assert.equal(ai.restart, false, 'the listener picks the engine up from .env before the next job');
  assert.equal(env().VIT_AI_PROVIDER, 'gemini');
  assert.equal(env().OPENAI_API_KEY, SECRET_VALUE, 'other values kept');
  s.setAi({ provider: 'openrouter', model: 'moonshotai/kimi-k2', apiKey: 'sk-or-new' }, 'admin');
  assert.equal(env().VIT_AI_API_KEY, 'sk-or-new', 'the key typed with the engine is saved with it');
  assert.ok(!JSON.stringify(s.view().ai).includes('sk-or-new'), 'the key is never read back');
  assert.throws(() => s.setAi({ provider: 'deepseek', model: 'deepseek-chat' }, 'admin'), /Paste your DeepSeek API key: the saved one is for OpenRouter/);
  assert.equal(s.aiEnv({ provider: 'deepseek' }).VIT_AI_API_KEY, '', 'another provider\'s key is not used for a test');
  s.setAi({ provider: 'claude', claudeMode: 'api', apiKey: 'sk-ant-api-x' }, 'admin');
  assert.equal(env().ANTHROPIC_API_KEY, 'sk-ant-api-x');
  const claude = s.setAi({ provider: 'claude', claudeMode: 'token', apiKey: 'sk-ant-oat-y' }, 'admin');
  assert.equal(claude.problem, '');
  assert.deepEqual([env().VIT_AI_PROVIDER, env().CLAUDE_CODE_OAUTH_TOKEN, env().ANTHROPIC_API_KEY || ''], ['claude', 'sk-ant-oat-y', ''], 'one Claude sign-in at a time');
  assert.equal(s.view().ai.claudeMode, 'token');
  assert.ok(!JSON.stringify(s.view().ai).includes('sk-ant-oat-y'));
  assert.equal(fs.statSync(path.join(root, '.env')).mode & 0o777, 0o600);
  const envBackup = backups(root).find((f) => f.endsWith('.env'));
  assert.equal(fs.statSync(path.join(root, 'data/settings-backups', envBackup)).mode & 0o777, 0o600);
});

test('keys are write-only: replaced in .env, never returned, never written to the log', () => {
  const { root, s, sd, env } = fixture();
  const r = s.setKey('GEMINI_API_KEY', 'AIza-new-secret-value', 'admin');
  assert.equal(env().GEMINI_API_KEY, 'AIza-new-secret-value');
  assert.ok(!JSON.stringify(r).includes('AIza-new-secret-value'));
  assert.ok(!fs.readFileSync(path.join(root, 'data/settings-audit.jsonl'), 'utf8').includes('AIza'));
  assert.ok(!JSON.stringify(sd.getTicket(r.ticket)).includes('AIza'));
  assert.equal(s.view().keys.find((k) => k.key === 'GEMINI_API_KEY').set, true);
});

test('add your own key: name and note in config, value only in .env, shown under Your keys', () => {
  const { root, s, env } = fixture();
  const r = s.addKey({ key: 'freshservice-api-key', value: 'fs-secret-999', note: 'Freshservice' }, 'admin');
  assert.equal(env().FRESHSERVICE_API_KEY, 'fs-secret-999');
  assert.ok(!JSON.stringify(r).includes('fs-secret-999'));
  const cfg = fs.readFileSync(path.join(root, 'config/custom-keys.json'), 'utf8');
  assert.ok(cfg.includes('FRESHSERVICE_API_KEY') && !cfg.includes('fs-secret-999'));
  assert.ok(!fs.readFileSync(path.join(root, 'data/settings-audit.jsonl'), 'utf8').includes('fs-secret-999'));
  assert.deepEqual(s.view().keys.find((k) => k.key === 'FRESHSERVICE_API_KEY'), { key: 'FRESHSERVICE_API_KEY', set: true, help: '', group: 'custom', for: 'Freshservice' });
  s.setKey('FRESHSERVICE_API_KEY', 'fs-new', 'admin'); // replaced like any other key
  assert.equal(env().FRESHSERVICE_API_KEY, 'fs-new');
  assert.throws(() => s.addKey({ key: 'OPENAI_API_KEY', value: 'x' }, 'admin'), /already on the list/);
  assert.throws(() => s.addKey({ key: 'VIT_SIMULATE', value: 'off' }, 'admin'), /team setting/);
  assert.throws(() => s.addKey({ key: 'VIT_ADMIN_PASSWORD_HASH', value: 'x' }, 'admin'), /capital letters/);
  assert.throws(() => s.addKey({ key: 'NEW_KEY', value: '' }, 'admin'), /value/);
  assert.throws(() => s.addKey({ key: 'bad name!', value: 'x' }, 'admin'), /capital letters/);
  for (const sys of ['PATH', 'NODE_OPTIONS', 'LD_PRELOAD', 'WEBHOOK_SECRET', 'TS_AUTHKEY']) assert.throws(() => s.addKey({ key: sys, value: 'x' }, 'admin'), /system runs|already on the list/, sys);
  assert.throws(() => s.removeKey('OPENAI_API_KEY', 'admin'), /wasn't added here/);
  s.removeKey('FRESHSERVICE_API_KEY', 'admin');
  assert.ok(!env().FRESHSERVICE_API_KEY);
  assert.ok(!s.view().keys.some((k) => k.key === 'FRESHSERVICE_API_KEY'));
  assert.equal(env().OPENAI_API_KEY, SECRET_VALUE, 'other keys are untouched');
  assert.ok(!fs.readFileSync(path.join(root, 'data/settings-audit.jsonl'), 'utf8').includes('fs-new'), 'removal is logged without the value');
});

test('MCP servers: switch off, change an agent\'s level, add your own and remove it', () => {
  const { root, s, env } = fixture();
  const extras = () => JSON.parse(fs.readFileSync(path.join(root, 'config/extra-mcp-servers.json'), 'utf8')).servers;

  const role = s.view().roles[0];
  const added = s.addServer({ name: 'Test Desk', vendor: 'TestDesk', command: 'npx -y @testdesk/mcp', roles: [role.id], keys: [{ key: 'TESTDESK_API_KEY', value: 'td-secret-123' }] }, 'admin');
  assert.equal(added.name, 'test-desk');
  assert.ok(extras()['test-desk'].added);
  assert.equal(readEnv(fs.readFileSync(path.join(root, '.env'), 'utf8')).TESTDESK_API_KEY, 'td-secret-123');
  assert.ok(!fs.readFileSync(path.join(root, 'config/extra-mcp-servers.json'), 'utf8').includes('td-secret-123'), 'the key stays in .env');
  assert.ok(!fs.readFileSync(path.join(root, 'data/settings-audit.jsonl'), 'utf8').includes('td-secret-123'));
  const name = 'test-desk';
  s.setServerEnabled(name, false, 'admin');
  assert.equal(extras()[name].enabled, false);
  const agent = s.view().agents.find((a) => a.name !== 'main').name;
  s.setAccess(name, agent, 'viewer', 'admin');
  assert.equal(extras()[name].access[agent], 'viewer');
  s.setAccess(name, agent, 'none', 'admin');
  assert.equal(extras()[name].access?.[agent], undefined);
  assert.deepEqual(s.view().keys.find((k) => k.key === 'TESTDESK_API_KEY'), { key: 'TESTDESK_API_KEY', set: true, help: '', group: 'server', for: 'TestDesk' }, 'switched off, but its saved key still shows');
  const v = s.view().servers.find((x) => x.name === 'test-desk');
  assert.equal(v.removable, true);
  assert.deepEqual(v.keys, [{ key: 'TESTDESK_API_KEY', set: true }]);
  s.removeServer('test-desk', 'admin');
  assert.deepEqual(s.view().quick.map((q) => q.id), ['microsoft', 'intune', 'jamf', 'azure', 'jsm', 'okta', 'crowdstrike', 'fleet', 'iru', 'addigy', 'atlassian-assets', 'confluence', 'notion', 'github', 'salesforce', 'netsuite', 'splunk', 'datadog', 'unifi', 'meraki', 'mist', 'firstbase', 'microsoft-defender', 'jamf-protect', 'google-apps', 'microsoft-365', 'google-cloud', 'oomnitza', 'freshdesk', 'hibob', 'bamboohr', 'workday'], 'Keys offers one-click servers');
  s.addQuickServer('intune', 'admin');
  assert.equal(env().INTUNE_MODE, 'live');
  assert.notEqual(env().M365_MODE, 'live', 'only Intune goes live');
  assert.ok(s.view().keys.find((k) => k.key === 'AZURE_CLIENT_ID').for.includes('Microsoft Intune'), 'one set of keys serves Azure and Intune');
  s.addQuickServer('atlassian-assets', 'admin');
  assert.ok(extras()['atlassian-assets'].allow.includes('queryAssetsObjectsUsingAql') && extras()['atlassian-assets'].allow.length === 13, 'Assets starts with only its read tools');
  s.addQuickServer('github', 'admin');
  assert.deepEqual([extras().github.url, extras().github.headers.Authorization], ['https://api.githubcopilot.com/mcp/readonly', 'Bearer ${GITHUB_MCP_TOKEN:-}'], 'GitHub: read-only address, token from Keys');
  s.addQuickServer('salesforce', 'admin');
  assert.deepEqual(extras().salesforce.oauth, { clientId: '${SALESFORCE_MCP_CLIENT_ID}', callbackPort: 38000, clientSecretKey: 'SALESFORCE_MCP_CLIENT_SECRET' }, 'Salesforce: your own External Client App');
  s.addQuickServer('iru', 'admin'); s.addQuickServer('addigy', 'admin');
  assert.deepEqual(extras().iru.headers, { 'X-API-Key': '${IRU_MCP_API_KEY:-}', 'X-MCP-Profile': '${IRU_MCP_PROFILE:-}' }, 'Iru: its own header names');
  assert.deepEqual(extras().addigy.headers, { 'x-api-key': '${ADDIGY_API_KEY:-}' });
  s.addQuickServer('microsoft', 'admin');
  assert.equal(extras().microsoft.enabled, true);
  assert.ok(s.view().keys.some((k) => k.key === 'MS_CLIENT_SECRET'));
  s.addQuickServer('firstbase', 'admin');
  assert.equal(env().FIRSTBASE_MODE, 'live');
  assert.ok(s.view().keys.some((k) => k.key === 'FIRSTBASE_API_KEY'));
  s.addQuickServer('jamf', 'admin');
  assert.equal(env().JAMF_MODE, 'live');
  assert.deepEqual(s.view().keys.filter((k) => k.for === 'Jamf Pro (built in)').map((k) => k.key), ['JAMF_CLIENT_ID', 'JAMF_CLIENT_SECRET', 'JAMF_URL']);
  s.addQuickServer('azure', 'admin');
  assert.match([extras().azure.command, ...extras().azure.args].join(' '), /npx -y @azure\/mcp@latest server start --read-only/);
  assert.equal(extras().azure.env.AZURE_MCP_COLLECT_TELEMETRY, 'false');
  assert.deepEqual(s.view().keys.filter((k) => k.for.includes('Microsoft Azure')).map((k) => [k.key, k.set]), [['AZURE_CLIENT_ID', false], ['AZURE_CLIENT_SECRET', false], ['AZURE_TENANT_ID', false]], 'its key boxes appear, empty');
  assert.deepEqual(s.view().quick.filter((q) => !q.pending).map((q) => q.id), ['jsm', 'okta', 'crowdstrike', 'fleet', 'confluence', 'notion', 'netsuite', 'splunk', 'datadog', 'unifi', 'meraki', 'mist', 'microsoft-defender', 'jamf-protect', 'google-apps', 'microsoft-365', 'google-cloud', 'oomnitza', 'freshdesk', 'hibob', 'bamboohr', 'workday']);
  assert.ok(s.view().quick.find((q) => q.id === 'firstbase').pending, 'added, keys still empty');
  s.setKey('FIRSTBASE_API_KEY', 'fb-key-value-123', 'admin');
  assert.equal(s.view().quick.find((q) => q.id === 'firstbase'), undefined, 'keys filled in: it leaves the list');
  assert.deepEqual(s.view().quick.find((q) => q.id === 'microsoft').needs, ['MS_TENANT_ID', 'MS_CLIENT_ID', 'MS_CLIENT_SECRET'], 'Entra waits for its keys too');
  s.removeQuickServer('microsoft', 'admin');
  assert.equal(extras().microsoft.enabled, false); assert.equal(s.view().quick.find((q) => q.id === 'microsoft').pending, false);
  s.addQuickServer('microsoft', 'admin');
  s.removeQuickServer('jamf', 'admin');
  assert.notEqual(env().JAMF_MODE, 'live'); assert.equal(s.view().quick.find((q) => q.id === 'jamf').pending, false, 'Remove undoes the add');
  s.removeQuickServer('azure', 'admin');
  assert.equal(extras().azure, undefined); assert.equal(s.view().quick.find((q) => q.id === 'azure').pending, false);
  s.addQuickServer('jamf', 'admin'); s.addQuickServer('azure', 'admin');
  s.addQuickServer('jsm', 'admin');
  assert.equal(extras().jsm.enabled, true, 'Jira is built in: the button switches it on');
  assert.ok(s.view().keys.some((k) => k.key === 'ATLASSIAN_API_TOKEN'));
  s.addQuickServer('okta', 'admin');
  assert.equal(extras().okta.env.OKTA_SCOPES, 'okta.users.read okta.groups.read okta.apps.read okta.logs.read', 'read-only scopes');
  s.addQuickServer('crowdstrike', 'admin');
  assert.match(extras().crowdstrike.args.join(' '), /falcon-mcp --read-only --exclude-tools falcon_execute_rtr_read_only_command/, 'read-only, no commands on hosts');
  s.addQuickServer('jamf-protect', 'admin');
  assert.match(extras()['jamf-protect'].args.join(' '), /jamf-mcp --products protect$/, 'only the Protect tools, not Jamf Pro');
  s.addQuickServer('microsoft-defender', 'admin');
  assert.equal(extras()['defender-triage'].url, 'https://sentinel.microsoft.com/mcp/triage');
  s.addQuickServer('google-apps', 'admin');
  assert.equal(extras()['google-drive'].url, 'https://drivemcp.googleapis.com/mcp/v1');
  assert.match(extras()['google-people'].auth, /oauth/);
  s.addQuickServer('google-cloud', 'admin');
  assert.equal(extras()['gcp-logging'].url, 'https://logging.googleapis.com/mcp');
  s.addQuickServer('oomnitza', 'admin');
  assert.deepEqual(s.view().quick.find((q) => q.id === 'oomnitza'), { id: 'oomnitza', vendor: 'Oomnitza', about: s.view().quick.find((q) => q.id === 'oomnitza').about, site: 'oomnitza.com', group: 'IT assets', pending: true, needs: ['OOMNITZA_MCP_TOKEN', 'OOMNITZA_MCP_URL'] }, 'added but keys left empty: it stays on the list to finish');
  assert.deepEqual([extras().oomnitza.url, extras().oomnitza.headers.Authorization], ['${OOMNITZA_MCP_URL}', 'Bearer ${OOMNITZA_MCP_TOKEN:-}'], 'its address and token both come from Keys');
  assert.deepEqual(s.view().keys.filter((k) => k.for === 'Oomnitza').map((k) => k.key), ['OOMNITZA_MCP_TOKEN', 'OOMNITZA_MCP_URL']);
  s.addQuickServer('freshdesk', 'admin');
  s.addQuickServer('hibob', 'admin');
  assert.equal(extras().hibob.url, 'https://mcp.hibob.com/mcp/public');
  s.addQuickServer('bamboohr', 'admin'); s.addQuickServer('workday', 'admin');
  for (const n of ['hibob', 'bamboohr', 'workday']) assert.ok(/oauth/.test(extras()[n].auth) && !extras()[n].headers.Authorization, `${n} signs in through the browser`);
  assert.equal(extras().workday.url, '${WORKDAY_MCP_URL}');
  s.addQuickServer('fleet', 'admin');
  assert.deepEqual([extras().fleet.url, extras().fleet.headers.Authorization], ['${FLEET_MCP_URL}', 'Bearer ${FLEET_MCP_TOKEN:-}'], 'Fleet: address and token from Keys');
  s.addQuickServer('microsoft', 'admin');
  assert.equal(s.view().servers.find((x) => x.name === 'microsoft').removable, true, 'Microsoft Entra can be removed');
  assert.equal(s.view().servers.find((x) => x.name === 'remote').removable, false, 'remote support stays');
  s.removeServer('microsoft', 'admin');
  assert.equal(extras().microsoft.enabled, false, 'removing a standard server switches it off');
  assert.equal(s.view().servers.find((x) => x.name === 'microsoft'), undefined, 'and it leaves Your MCP servers until added again');
  s.addQuickServer('microsoft-365', 'admin');
  assert.ok(extras()['microsoft-365'].args.includes('--read-only'), 'Microsoft 365 apps stay read-only');
  assert.equal(extras()['microsoft-365'].env.MS365_MCP_CLIENT_ID, '${MS365_MCP_CLIENT_ID:-}', 'Microsoft 365 apps use your own Entra app from Keys');
  assert.deepEqual(s.view().quick.find((q) => q.id === 'microsoft-365').needs, ['MS365_MCP_TENANT_ID', 'MS365_MCP_CLIENT_ID', 'MS365_MCP_CLIENT_SECRET']);
  s.addQuickServer('google-apps', 'admin');
  assert.deepEqual(extras()['google-drive'].oauth, { clientId: '${GOOGLE_MCP_CLIENT_ID}', callbackPort: 8765, clientSecretKey: 'GOOGLE_MCP_CLIENT_SECRET' }, 'Google signs in with your own OAuth client');
  assert.equal(extras()['google-drive'].headers.Authorization, undefined);
  assert.deepEqual(s.view().quick.find((q) => q.id === 'google-apps').needs, ['GOOGLE_MCP_CLIENT_ID', 'GOOGLE_MCP_CLIENT_SECRET'], 'Google asks for its client ID and secret');
  assert.deepEqual(s.view().quick.filter((q) => !q.pending).map((q) => q.id), ['microsoft', 'confluence', 'notion', 'netsuite', 'splunk', 'datadog', 'unifi', 'meraki', 'mist'], 'the removed Microsoft Entra is back on the list');
  assert.equal(extras()['test-desk'], undefined);
  const conns = JSON.parse(fs.readFileSync(path.join(root, 'config/connections.json'), 'utf8'));
  assert.ok(!conns.roles.some((r) => (r.connections || []).some((c) => c.mcp === 'test-desk')));
});

test('Settings open only behind the login (VIT_SETTINGS=on) or on this machine', () => {
  const req = (addr, headers = {}) => ({ socket: { remoteAddress: addr }, headers });
  assert.equal(settingsAllowed(req('127.0.0.1'), {}), true);
  assert.equal(settingsAllowed(req('192.168.5.20'), {}), false);
  assert.equal(settingsAllowed(req('127.0.0.1', { 'x-forwarded-for': '8.8.8.8' }), {}), false);
  assert.equal(settingsAllowed(req('172.18.0.3'), { VIT_SETTINGS: 'on' }), true);
  assert.equal(settingsAllowed(req('127.0.0.1'), { VIT_SETTINGS: 'off' }), false);
  const basic = (u) => ({ authorization: 'Basic ' + Buffer.from(`${u}:pw`).toString('base64') });
  assert.equal(settingsAllowed(req('172.18.0.3', basic('admin')), { VIT_SETTINGS: 'on', VIT_SETTINGS_USERS: 'admin, it-lead' }), true);
  assert.equal(settingsAllowed(req('172.18.0.3', basic('maya')), { VIT_SETTINGS: 'on', VIT_SETTINGS_USERS: 'admin, it-lead' }), false);
  assert.equal(whoFrom({ headers: { authorization: 'Basic ' + Buffer.from('admin:hunter2').toString('base64') } }), 'admin');
  assert.equal(whoFrom({ headers: {} }), 'local');
});

test('a .env mounted on its own (Docker) is rewritten in place when it cannot be replaced', () => {
  const { s, env } = fixture();
  const rename = fs.renameSync;
  fs.renameSync = () => { const e = new Error('busy'); e.code = 'EBUSY'; throw e; };
  try { s.setRule('VIT_SIMULATE', 'on', 'admin'); } finally { fs.renameSync = rename; }
  assert.equal(env().VIT_SIMULATE, 'on');
});

test('custom roles: add one with its own job and instructions, standard roles cannot be removed', () => {
  const { root, s } = fixture();
  const body = 'You are the Facilities Coordinator. Work desk moves and access cards; ask senior IT before anything costs money.';
  assert.throws(() => s.addRole({ name: 'help-desk-tech', description: 'Something long enough', body }, 'admin'), /already a role/);
  assert.throws(() => s.addRole({ name: 'facilities', description: 'short', body }, 'admin'), /one line|Say in a line/);
  s.addRole({ name: 'Facilities Coordinator', title: 'Facilities Coordinator', description: 'Desk moves, building access cards and meeting room AV.', model: 'haiku', effort: 'low', body }, 'admin');
  assert.match(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8'), /^\| facilities-coordinator \| Facilities Coordinator: Desk moves.* \(custom\) \| Live \|$/m, 'the team rules list the new role');
  const f = path.join(root, 'claude-config/dot-claude/agents/facilities-coordinator.md');
  assert.match(fs.readFileSync(f, 'utf8'), /^---\nname: facilities-coordinator\n[\s\S]*tools: Read, Grep, Glob, mcp__servicedesk__\*\n[\s\S]*custom: true\n---/);
  const a = s.view().agents.find((x) => x.name === 'facilities-coordinator');
  assert.deepEqual([a.custom, a.title, a.model, a.effort], [true, 'Facilities Coordinator', 'haiku', 'low']);
  assert.throws(() => s.removeRole('help-desk-tech', 'admin'), /standard roles/);
  s.removeRole('facilities-coordinator', 'admin');
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8'), /facilities-coordinator/, 'and drop it when it goes');
  assert.ok(!fs.existsSync(f));
});

test('chat: Slack, Teams and webhooks saved to .env, tokens never returned, a new webhook secret shown once', () => {
  const { root, s, env } = fixture();
  assert.throws(() => s.setChat({ slackBot: 'nope' }, 'admin'), /xoxb-/);
  assert.throws(() => s.setChat({ channels: 'general' }, 'admin'), /channel id/);
  s.setChat({ slackBot: 'xoxb-111-secret', slackApp: 'xapp-222-secret', channels: 'C0123ABCD, C0456EFGH', staff: 'alex@acme.com' }, 'admin');
  assert.deepEqual([env().SLACK_BOT_TOKEN, env().ASK_IT_SLACK_CHANNELS, env().ASK_IT_STAFF], ['xoxb-111-secret', 'C0123ABCD,C0456EFGH', 'alex@acme.com']);
  const v = s.view().chat;
  assert.equal(v.slack.connected, true);
  assert.ok(!JSON.stringify(s.view()).includes('xoxb-111-secret'));
  const r = s.setChat({ newWebhookSecret: true }, 'admin');
  assert.equal(r.secret, env().WEBHOOK_SECRET);
  assert.ok(!fs.readFileSync(path.join(root, 'data/settings-audit.jsonl'), 'utf8').includes(r.secret), 'the secret is not logged');
  assert.equal(s.view().chat.webhooks.connected, true);
});

test('the Confluence token shows on the Keys page once a Confluence space is set, and can be saved there', () => {
  const { s, root } = fixture();
  assert.ok(!s.view().keys.some((k) => k.key === 'DOCS_CONFLUENCE_TOKEN'));
  s.setRule('DOCS_CONFLUENCE_SPACE', 'IT', 'tester');
  const k = s.view().keys.find((x) => x.key === 'DOCS_CONFLUENCE_TOKEN');
  assert.ok(k && k.set === false && /Confluence/.test(k.for));
  s.setKey('DOCS_CONFLUENCE_TOKEN', 'tok-123', 'tester');
  assert.match(fs.readFileSync(path.join(root, '.env'), 'utf8'), /DOCS_CONFLUENCE_TOKEN=tok-123/);
  assert.ok(!JSON.stringify(s.view()).includes('tok-123'));
});
