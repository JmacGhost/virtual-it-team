#!/usr/bin/env node
// Lead / Editor / Viewer access per agent on each MCP server in config/extra-mcp-servers.json.
//   npm run access                                   table of every agent's level on every enabled server
//   npm run access -- --all                          include servers that are switched off
//   npm run access -- set <server> <agent> <level>   level = viewer | editor | lead | none
// A server with "access" uses levels; one with only "agents" + "allow" works as before (every listed agent = viewer).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { current } from '../mcp/servicedesk/agents.mjs';

export const LEVELS = ['viewer', 'editor', 'lead'];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extrasPath = path.join(root, 'config/extra-mcp-servers.json');

/** agent -> level for one server */
export function agentAccess(s) {
  const raw = s.access ? Object.entries(s.access) : (s.agents || []).map((a) => [a, 'viewer']);
  // a retired role's level goes to the agent that took over its work (the higher level wins)
  const out = {};
  for (const [a, l] of raw) { const to = current(a); if (!(to in out) || LEVELS.indexOf(l) > LEVELS.indexOf(out[to])) out[to] = l; }
  return out;
}

/** tool names (without the mcp__server__ prefix) an agent at this level gets; ['*'] = every tool */
export function toolsForLevel(s, level) {
  if (!LEVELS.includes(level)) return [];
  if (!s.access) return s.allow === '*' ? ['*'] : [...(s.allow || [])];
  const out = [];
  for (const l of LEVELS.slice(0, LEVELS.indexOf(level) + 1)) {
    const t = (s.tools || {})[l];
    if (t === '*') return ['*'];
    out.push(...(t || []));
  }
  return [...new Set(out)];
}

/** agent -> [full tool names] across all enabled servers */
export function grants(servers) {
  const out = {};
  for (const [name, s] of Object.entries(servers)) {
    if (!s.enabled) continue;
    for (const [agent, level] of Object.entries(agentAccess(s)))
      for (const t of toolsForLevel(s, level)) (out[agent] ||= []).push(`mcp__${name}__${t}`);
  }
  return out;
}

export function setAccess(extras, server, agent, level, knownAgents) {
  const s = extras.servers[server];
  if (!s) throw new Error(`No MCP server called ${server}. Pick one of: ${Object.keys(extras.servers).join(', ')}`);
  if (knownAgents && !knownAgents.includes(agent)) throw new Error(`No agent called ${agent}. Pick one of: ${knownAgents.join(', ')}`);
  if (![...LEVELS, 'none'].includes(level)) throw new Error(`Level must be viewer, editor, lead or none`);
  if (!s.access) { // move this server over to levels, keeping today's tools as the viewer level
    s.access = agentAccess(s);
    s.tools = { viewer: s.allow === '*' ? '*' : [...(s.allow || [])], editor: [], lead: [] };
    delete s.agents; delete s.allow;
  }
  if (level === 'none') delete s.access[agent]; else s.access[agent] = level;
  if (level !== 'none' && level !== 'viewer' && s.tools[level] !== '*' && !(s.tools[level] || []).length)
    return `${agent} is ${level} on ${server}, but no extra tools are listed for that level yet, so it has the same tools as the level below. Add them under tools.${level} in config/extra-mcp-servers.json.`;
  return `${agent} is now ${level === 'none' ? 'removed from' : level + ' on'} ${server}.`;
}

export function table(servers, agents, { all = false } = {}) {
  const names = Object.entries(servers).filter(([, s]) => all || s.enabled).map(([n]) => n);
  if (!names.length) return 'No MCP servers are switched on yet. Use npm run access -- --all to see them all.';
  const short = { viewer: 'Viewer', editor: 'Editor', lead: 'Lead' };
  const w = Math.max(...agents.map((a) => a.length)) + 2;
  const cols = names.map((n) => Math.max(n.length, 6) + 2);
  const L = [''.padEnd(w) + names.map((n, i) => n.padEnd(cols[i])).join('')];
  for (const a of agents) L.push(a.padEnd(w) + names.map((n, i) => (short[agentAccess(servers[n])[a]] || '-').padEnd(cols[i])).join(''));
  return L.join('\n');
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const extras = JSON.parse(fs.readFileSync(extrasPath, 'utf8'));
  const agents = fs.readdirSync(path.join(root, 'claude-config/dot-claude/agents')).map((f) => f.replace(/\.md$/, '')).sort();
  const [cmd, server, agent, level] = process.argv.slice(2).filter((a) => a !== '--all');
  if (cmd === 'set') {
    try { console.log(setAccess(extras, server, agent, level, agents)); }
    catch (e) { console.error(e.message); process.exit(1); }
    fs.writeFileSync(extrasPath, JSON.stringify(extras, null, 2) + '\n');
    console.log('Saved. Run npm run install-config (or restart the team) so the agents get their new tools.');
  } else {
    console.log(table(extras.servers, agents, { all: process.argv.includes('--all') }));
    console.log('\nLead = every tool · Editor = read + update · Viewer = read only · - = no access');
    console.log('Change one: npm run access -- set <server> <agent> <viewer|editor|lead|none>');
  }
}
