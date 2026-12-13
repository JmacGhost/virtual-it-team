#!/usr/bin/env node
// Copies the agents, skills and settings into .claude/ and writes .mcp.json.
// - Okta + Google (VIT_IDENTITY_PROVIDER=okta): the Microsoft 365 read-only server is left out.
// - Vendors' own MCP servers enabled in config/extra-mcp-servers.json are added, and only their
//   tools for each agent's access level (viewer / editor / lead, or the old agents + allow list) are given to it.
// - Servers split into apps (config/tool-apps.json): each agent gets only the tools of the apps its role groups may use.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { agentAccess, toolsForLevel } from './access-levels.mjs';
import { loadToolApps, applyToTools, ADDABLE } from './tool-apps.mjs';
import { RETIRED } from '../mcp/servicedesk/agents.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
fs.mkdirSync('.claude', { recursive: true });
// a custom role removed in Settings must not linger in the installed copy
const srcAgents = new Set(fs.readdirSync('claude-config/dot-claude/agents'));
if (fs.existsSync('.claude/agents')) for (const f of fs.readdirSync('.claude/agents')) if (!srcAgents.has(f) && /^custom:\s*true\s*$/m.test(fs.readFileSync(`.claude/agents/${f}`, 'utf8'))) fs.rmSync(`.claude/agents/${f}`);
// roles folded into another agent must not linger in the installed copy either
for (const a of Object.keys(RETIRED)) fs.rmSync(`.claude/agents/${a}.md`, { force: true });
fs.cpSync('claude-config/dot-claude', '.claude', { recursive: true });
// custom roles (added in Settings > Roles): Triage and the Help Desk Lead learn where to send their work
const custom = [...srcAgents].map((f) => fs.readFileSync(`claude-config/dot-claude/agents/${f}`, 'utf8')).filter((t) => /^custom:\s*true\s*$/m.test(t.split('\n---')[0]))
  .map((t) => ({ name: (t.match(/^name:\s*(.+)$/m) || [])[1], description: (t.match(/^description:\s*(.+)$/m) || [])[1] || '' })).filter((a) => a.name);
if (custom.length) for (const a of ['help-desk-triage', 'help-desk-lead']) {
  const f = `.claude/agents/${a}.md`;
  if (fs.existsSync(f)) fs.appendFileSync(f, `\n## Custom roles (added in Settings)\nThese roles were added by your company. Send them work that matches what they do, the same way as the routes above:\n${custom.map((c) => `- \`${c.name}\`: ${c.description} Assign to \`${c.name}\` and hand it over.`).join('\n')}\n`);
}

const envFile = fs.existsSync('.env') ? fs.readFileSync('.env', 'utf8') : '';
const provider = (process.env.VIT_IDENTITY_PROVIDER || (envFile.match(/^VIT_IDENTITY_PROVIDER=(.*)$/m) || [])[1] || 'microsoft').replace(/"/g, '').trim().toLowerCase();
const mcp = JSON.parse(fs.readFileSync('claude-config/mcp.json', 'utf8'));
// VIT_MS365_SERVER=off drops the big Microsoft 365 server (AZURE_* keys) when you use the Entra groups server (MS_* keys) instead
const ms365Off = /^(off|false|no)$/i.test((process.env.VIT_MS365_SERVER || (envFile.match(/^VIT_MS365_SERVER=(.*)$/m) || [])[1] || '').replace(/"/g, '').trim());
if (provider === 'okta' || ms365Off) delete mcp.mcpServers.ms365;

// A pre-registered OAuth client (e.g. Google's MCP servers): the client ID goes in .mcp.json; the secret
// can't, so it's stored in the keychain by adding the server once more at local scope with --client-secret.
const envVal = (k) => process.env[k] || ((envFile.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1] || '').replace(/^"|"$/g, '').trim();
function oauthClient(name, entry, o) {
  const clientId = String(o.clientId || '').replace(/\$\{(\w+)(:-[^}]*)?\}/g, (_, k) => envVal(k));
  if (!clientId) { console.log(`  ${name}: add its OAuth client ID and secret under Keys, then reinstall`); return; }
  entry.oauth = { clientId, ...(o.callbackPort ? { callbackPort: o.callbackPort } : {}) };
  const secret = o.clientSecretKey ? envVal(o.clientSecretKey) : '';
  if (!secret) return;
  const run = (args) => spawnSync('claude', args, { env: { ...process.env, MCP_CLIENT_SECRET: secret }, stdio: 'ignore', timeout: 20000 });
  run(['mcp', 'remove', name, '-s', 'local']);
  const r = run(['mcp', 'add-json', name, JSON.stringify(entry), '--client-secret', '-s', 'local']);
  console.log(r.status === 0 ? `  ${name}: OAuth client secret stored in the keychain` : `  ${name}: couldn't store the OAuth client secret (is the claude CLI installed?). Run: claude mcp add-json ${name} '<its .mcp.json entry>' --client-secret -s local`);
}
const extras = Object.entries(JSON.parse(fs.readFileSync('config/extra-mcp-servers.json', 'utf8')).servers || {}).filter(([, s]) => s.enabled);
const settings = JSON.parse(fs.readFileSync('.claude/settings.json', 'utf8'));
const toolsFor = {}; // agent -> extra tools
for (const [name, s] of extras) {
  const unfilled = s.url ? String(s.url).startsWith('REPLACE') : (!s.command || s.command === 'REPLACE' || (s.args || []).some((a) => String(a).startsWith('REPLACE')));
  if (unfilled) { console.log(`Skipped ${name}: fill in its ${s.url ? 'url' : 'command'} in config/extra-mcp-servers.json`); continue; }
  mcp.mcpServers[name] = s.url ? { type: 'http', url: s.url, headers: s.headers || {} } : { command: s.command, args: s.args || [], env: s.env || {} };
  if (s.url && s.oauth) oauthClient(name, mcp.mcpServers[name], s.oauth);
  settings.enabledMcpjsonServers = [...new Set([...(settings.enabledMcpjsonServers || []), name])];
  // each agent gets the tools for its level (viewer / editor / lead); servers without "access" use agents + allow (viewer)
  const access = agentAccess(s);
  for (const [agent, level] of Object.entries(access)) for (const t of toolsForLevel(s, level)) (toolsFor[agent] ||= []).push(`mcp__${name}__${t}`);
  const summary = Object.entries(access).map(([a, l]) => `${a} (${l}: ${toolsForLevel(s, l)[0] === '*' ? 'all tools' : toolsForLevel(s, l).length + ' tools'})`).join(', ');
  console.log(`Added ${s.vendor || name} MCP server for ${summary || 'no agents'}${s.auth && /oauth|sso/i.test(s.auth) ? '. Sign in once: start claude and run /mcp' : ''}`);
  if (!Object.values(access).some((l) => toolsForLevel(s, l).length)) console.log(`  Note: ${name} has no tools listed yet, so no agent can use it. Run npm run connect -- --tools ${name}, or list them in config/extra-mcp-servers.json.`);
}
fs.writeFileSync('.mcp.json', JSON.stringify(mcp, null, 2) + '\n');
fs.writeFileSync('.claude/settings.json', JSON.stringify(settings, null, 2) + '\n');
for (const [agent, tools] of Object.entries(toolsFor)) {
  const f = `.claude/agents/${agent}.md`;
  if (fs.existsSync(f)) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^tools: (.*)$/m, (m, t) => `tools: ${t}, ${tools.join(', ')}`));
}
// apps within a server: replace each agent's tools on that server with the tools of the apps its groups may use
const apps = loadToolApps(root);
const present = new Set(Object.keys(mcp.mcpServers));
const sized = {};
for (const f of fs.readdirSync('.claude/agents').filter((x) => x.endsWith('.md'))) {
  const agent = f.replace(/\.md$/, '');
  const text = fs.readFileSync(`.claude/agents/${f}`, 'utf8');
  const m = text.match(/^tools: (.*)$/m);
  if (!m) continue;
  const { line, changes } = applyToTools(m[1], agent, apps, { root, addable: ADDABLE, present });
  if (line !== m[1]) fs.writeFileSync(`.claude/agents/${f}`, text.replace(/^tools: .*$/m, () => `tools: ${line}`));
  for (const [server, c] of Object.entries(changes)) (sized[server] ||= []).push(`${agent} ${c.tools} tools (about ${c.tokens.toLocaleString()} tokens)`);
}
for (const [server, list] of Object.entries(sized)) console.log(`Apps on ${server}: ${list.join(', ')}`);
console.log(`Installed .claude/ (agents, skills, settings) and .mcp.json for ${provider === 'okta' ? 'Okta + Google Workspace' : provider === 'okta-microsoft' ? 'Okta + Microsoft 365' : 'Microsoft 365'}`);
