#!/usr/bin/env node
// Copies the agents, skills and settings into .claude/ and writes .mcp.json.
// - Okta + Google (VIT_IDENTITY_PROVIDER=okta): the Microsoft 365 read-only server is left out.
// - Vendors' own MCP servers enabled in config/extra-mcp-servers.json are added, and only their
//   listed read-only tools are given to the Network Engineer.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
fs.mkdirSync('.claude', { recursive: true });
fs.cpSync('claude-config/dot-claude', '.claude', { recursive: true });

const envFile = fs.existsSync('.env') ? fs.readFileSync('.env', 'utf8') : '';
const provider = (process.env.VIT_IDENTITY_PROVIDER || (envFile.match(/^VIT_IDENTITY_PROVIDER=(.*)$/m) || [])[1] || 'microsoft').replace(/"/g, '').trim().toLowerCase();
const mcp = JSON.parse(fs.readFileSync('claude-config/mcp.json', 'utf8'));
if (provider === 'okta') delete mcp.mcpServers.ms365;

const extras = Object.entries(JSON.parse(fs.readFileSync('config/extra-mcp-servers.json', 'utf8')).servers || {}).filter(([, s]) => s.enabled);
const settings = JSON.parse(fs.readFileSync('.claude/settings.json', 'utf8'));
const toolsFor = {}; // agent -> extra tools
for (const [name, s] of extras) {
  const unfilled = s.url ? String(s.url).startsWith('REPLACE') : (!s.command || s.command === 'REPLACE' || (s.args || []).some((a) => String(a).startsWith('REPLACE')));
  if (unfilled) { console.log(`Skipped ${name}: fill in its ${s.url ? 'url' : 'command'} in config/extra-mcp-servers.json`); continue; }
  mcp.mcpServers[name] = s.url ? { type: 'http', url: s.url, headers: s.headers || {} } : { command: s.command, args: s.args || [], env: s.env || {} };
  settings.enabledMcpjsonServers = [...new Set([...(settings.enabledMcpjsonServers || []), name])];
  // allow: "*" = every tool (only where the vendor keeps it read-only, like Okta with .read scopes); else the exact tool names
  const allow = s.allow === '*' ? ['*'] : (s.allow || []);
  for (const agent of s.agents || ['network-engineer']) for (const t of allow) (toolsFor[agent] ||= []).push(`mcp__${name}__${t}`);
  console.log(`Added ${s.vendor || name} MCP server for ${(s.agents || ['network-engineer']).join(', ')} with ${s.allow === '*' ? 'all its (read-only) tools' : `${allow.length} read-only tool(s)`}${s.auth && /oauth|sso/i.test(s.auth) ? '. Sign in once: start claude and run /mcp' : ''}`);
  if (!allow.length) console.log(`  Note: ${name} has no tools in its allow list yet, so no agent can use it. Ask Claude to list its tools and copy the read-only ones into config/extra-mcp-servers.json.`);
}
fs.writeFileSync('.mcp.json', JSON.stringify(mcp, null, 2) + '\n');
fs.writeFileSync('.claude/settings.json', JSON.stringify(settings, null, 2) + '\n');
for (const [agent, tools] of Object.entries(toolsFor)) {
  const f = `.claude/agents/${agent}.md`;
  if (fs.existsSync(f)) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^tools: (.*)$/m, (m, t) => `tools: ${t}, ${tools.join(', ')}`));
}
console.log(`Installed .claude/ (agents, skills, settings) and .mcp.json for ${provider === 'okta' ? 'Okta + Google Workspace' : 'Microsoft 365'}`);
