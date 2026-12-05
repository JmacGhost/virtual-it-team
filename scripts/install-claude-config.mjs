#!/usr/bin/env node
// Copies the agents, skills and settings into .claude/ and writes .mcp.json.
// - Okta + Google (VIT_IDENTITY_PROVIDER=okta): the Microsoft 365 read-only server is left out.
// - Vendors' own MCP servers enabled in config/extra-mcp-servers.json are added, and only their
//   tools for each agent's access level (viewer / editor / lead, or the old agents + allow list) are given to it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentAccess, toolsForLevel } from './access-levels.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
fs.mkdirSync('.claude', { recursive: true });
fs.cpSync('claude-config/dot-claude', '.claude', { recursive: true });

const envFile = fs.existsSync('.env') ? fs.readFileSync('.env', 'utf8') : '';
const provider = (process.env.VIT_IDENTITY_PROVIDER || (envFile.match(/^VIT_IDENTITY_PROVIDER=(.*)$/m) || [])[1] || 'microsoft').replace(/"/g, '').trim().toLowerCase();
const mcp = JSON.parse(fs.readFileSync('claude-config/mcp.json', 'utf8'));
if (provider !== 'microsoft') delete mcp.mcpServers.ms365; // Okta + Google, or other: no Microsoft 365 server

const extras = Object.entries(JSON.parse(fs.readFileSync('config/extra-mcp-servers.json', 'utf8')).servers || {}).filter(([, s]) => s.enabled);
const settings = JSON.parse(fs.readFileSync('.claude/settings.json', 'utf8'));
const toolsFor = {}; // agent -> extra tools
for (const [name, s] of extras) {
  const unfilled = s.url ? String(s.url).startsWith('REPLACE') : (!s.command || s.command === 'REPLACE' || (s.args || []).some((a) => String(a).startsWith('REPLACE')));
  if (unfilled) { console.log(`Skipped ${name}: fill in its ${s.url ? 'url' : 'command'} in config/extra-mcp-servers.json`); continue; }
  mcp.mcpServers[name] = s.url ? { type: 'http', url: s.url, headers: s.headers || {} } : { command: s.command, args: s.args || [], env: s.env || {} };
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
console.log(`Installed .claude/ (agents, skills, settings) and .mcp.json for ${provider === 'okta' ? 'Okta + Google Workspace' : provider === 'other' ? 'another identity provider (through your own MCP servers)' : 'Microsoft 365'}`);
