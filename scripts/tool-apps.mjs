#!/usr/bin/env node
// Apps within an MCP server, and role groups that may use them (config/tool-apps.json).
// A server with many tools (Microsoft 365 has 190) is split into apps: Users, Groups, Mail, Teams…
// A role group is a set of agents. For each server you tick which apps each group may use; an agent
// gets the tools of every app its groups may use, and nothing else from that server.
// Every tool an agent can use is re-read on every step, so fewer apps means fewer tokens.
//   npm run tool-apps            what each agent gets on each server, with its size in tokens
// Only servers listed under "servers" are managed this way. On a server you added yourself, apps only
// narrow what the agent's Access level already gives it: they never add a tool its level doesn't.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfgPath = (root) => path.join(root, 'config/tool-apps.json');
const catPath = (root, server) => path.join(root, 'config/tool-catalog', `${server}.json`);
const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

// First match wins, so the more specific apps come first.
export const APP_RULES = [
  ['sign-in', 'Sign-in check', /^(verify-login|list-accounts)$/],
  ['shared-mail', 'Shared mailboxes and other people’s mail', /shared-mailbox/],
  ['sharepoint', 'SharePoint sites', /sharepoint/],
  ['notes-tasks', 'OneNote, To Do and Planner', /onenote|todo|planner|(^|-)plan(-|s?$)/],
  ['meetings', 'Meetings, recordings and transcripts', /online-meeting|meeting-(attendance|recording|transcript)|webinar|transcript|adhoc-call/],
  ['teams-chat', 'Teams chats', /chat/],
  ['teams-channels', 'Teams and channels', /team|channel/],
  ['presence', 'Presence (available, busy, away)', /presence/],
  ['group-activity', 'Group conversations and calendars', /group-(conversations|threads|events|calendar)/],
  ['groups', 'Groups and memberships', /group|membership/],
  ['users', 'Users and managers', /user|manager|direct-reports|profile|people/],
  ['mail', 'Mailbox of the signed-in account', /mail|inbox|outlook-categor/],
  ['calendar', 'Calendars and rooms', /calendar|event|schedule|meeting-times|room/],
  ['contacts', 'Contacts', /contact/],
  ['files', 'OneDrive and files', /drive|file|excel|download|folder/],
  ['search', 'Search and Copilot', /search|copilot/],
  ['devices', 'Devices', /(^|[-_])(devices?|computers?|endpoints?|machines?|hosts?)([-_]|$)/],
  ['alerts', 'Alerts and incidents', /(^|[-_])(alerts?|incidents?|detections?|threats?|vulns?|vulnerabilit\w*|risks?|sign-?ins?|audit\w*)([-_]|$)/],
  ['tickets', 'Tickets and requests', /(^|[-_])(tickets?|issues?|requests?|cases?)([-_]|$)/],
  ['network', 'Sites and network', /(^|[-_])(sites?|networks?|wifi|wlans?|switch(es)?|firewalls?|vlans?|ports?)([-_]|$)/],
  ['other', 'Other', /./],
];

/** [{ id, name, tools: [{ name, tokens }], tokens }] in APP_RULES order, empty apps left out */
export function groupIntoApps(tools) {
  const apps = APP_RULES.map(([id, name]) => ({ id, name, tools: [], tokens: 0 }));
  for (const t of tools) {
    const i = APP_RULES.findIndex(([, , re]) => re.test(String(t.name).toLowerCase()));
    apps[i].tools.push(t);
    apps[i].tokens += t.tokens || 0;
  }
  return apps.filter((a) => a.tools.length);
}

export function loadToolApps(root = ROOT) {
  const f = cfgPath(root);
  const j = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  return { ...j, groups: j.groups || {}, servers: j.servers || {} };
}
export function saveToolApps(root, cfg) {
  fs.writeFileSync(cfgPath(root), JSON.stringify(cfg, null, 2) + '\n');
}

/** the tools a server was last seen to have: [{ name, tokens, description? }] */
export function loadCatalog(root, server) {
  const f = catPath(root, server);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).tools || [] : [];
}
/** found = tools as the server lists them; the size is the tool's own definition, about 3 characters a token */
export function saveCatalog(root, server, found, from = '') {
  fs.mkdirSync(path.dirname(catPath(root, server)), { recursive: true });
  const tools = found.map((t) => ({ name: t.name, tokens: Math.round(JSON.stringify(t).length / 3), description: String(t.description || '').slice(0, 200) }));
  fs.writeFileSync(catPath(root, server), JSON.stringify({ server, from, listed: new Date().toISOString().slice(0, 10), tools }, null, 1) + '\n');
  return tools;
}

/** group ids an agent belongs to */
export const groupsOf = (cfg, agent) => Object.entries(cfg.groups).filter(([, g]) => (g.agents || []).includes(agent)).map(([id]) => id);

/** app ids an agent may use on a server */
export function appsFor(cfg, server, agent) {
  const grants = cfg.servers[server]?.grants || {};
  return [...new Set(groupsOf(cfg, agent).flatMap((g) => grants[g] || []))];
}

/** tool names an agent may use on a managed server (before its Access level is applied) */
export function toolsFor(cfg, server, agent, catalog) {
  const want = new Set(appsFor(cfg, server, agent));
  return groupIntoApps(catalog).filter((a) => want.has(a.id)).flatMap((a) => a.tools.map((t) => t.name));
}

/**
 * Rewrites one agent's "tools:" list for the managed servers.
 * builtIn servers: the agent gets exactly its apps' tools. Your own servers: apps ∩ what its level already gives.
 * Returns { line, changes: { server: { tools, tokens } } }.
 */
export function applyToTools(toolsLine, agent, cfg, { root = ROOT, builtIn = new Set(), present = null } = {}) {
  let list = String(toolsLine).split(',').map((s) => s.trim()).filter(Boolean);
  const changes = {};
  for (const server of Object.keys(cfg.servers)) {
    if (present && !present.has(server)) continue;
    const catalog = loadCatalog(root, server);
    if (!catalog.length) continue; // nothing known about it yet: leave the agent as it is
    const mine = (t) => t === `mcp__${server}` || t.startsWith(`mcp__${server}__`);
    const had = list.filter(mine);
    list = list.filter((t) => !mine(t));
    let tools = toolsFor(cfg, server, agent, catalog);
    if (!builtIn.has(server)) {
      const all = had.some((t) => t === `mcp__${server}` || t === `mcp__${server}__*`);
      const level = new Set(had.map((t) => t.slice(`mcp__${server}__`.length)));
      tools = all ? tools : tools.filter((t) => level.has(t));
    }
    const sizes = new Map(catalog.map((t) => [t.name, t.tokens || 0]));
    list.push(...tools.map((t) => `mcp__${server}__${t}`));
    if (had.length || tools.length) changes[server] = { tools: tools.length, tokens: tools.reduce((n, t) => n + (sizes.get(t) || 0), 0) };
  }
  return { line: list.join(', '), changes };
}

/** what the page shows: each managed server's apps, who may use them, and each agent's size */
export function overview(root, cfg, agents, servers) {
  return Object.keys({ ...cfg.servers, ...Object.fromEntries(servers.map((s) => [s, 1])) }).map((name) => {
    const catalog = loadCatalog(root, name);
    const apps = groupIntoApps(catalog).map((a) => ({ id: a.id, name: a.name, tokens: a.tokens, tools: a.tools.map((t) => ({ name: t.name, tokens: t.tokens || 0, description: t.description || '' })) }));
    const managed = !!cfg.servers[name];
    const perAgent = agents.map((agent) => {
      const ids = new Set(appsFor(cfg, name, agent));
      return { agent, apps: [...ids], tokens: apps.filter((a) => ids.has(a.id)).reduce((n, a) => n + a.tokens, 0) };
    });
    return { name, managed, known: catalog.length, totalTokens: apps.reduce((n, a) => n + a.tokens, 0), apps, grants: cfg.servers[name]?.grants || {}, perAgent };
  });
}

// ---- changes from the Settings page ----
export function setGroup(cfg, id, { name, agents }, knownAgents) {
  const gid = String(id || name || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!ID.test(gid)) throw new Error('Give the group a name');
  const bad = (agents || []).filter((a) => !knownAgents.includes(a));
  if (bad.length) throw new Error(`No agent called ${bad[0]}`);
  cfg.groups[gid] = { name: String(name || cfg.groups[gid]?.name || gid).slice(0, 80), agents: [...new Set(agents || [])] };
  return gid;
}
export function removeGroup(cfg, id) {
  if (!cfg.groups[id]) throw new Error(`No group called ${id}`);
  delete cfg.groups[id];
  for (const s of Object.values(cfg.servers)) delete (s.grants || {})[id];
}
export function setGrant(cfg, server, group, app, on) {
  if (!cfg.groups[group]) throw new Error(`No group called ${group}`);
  if (!APP_RULES.some(([id]) => id === app)) throw new Error(`No app called ${app}`);
  const s = (cfg.servers[server] ||= { grants: {} });
  const now = new Set((s.grants ||= {})[group] || []);
  if (on) now.add(app); else now.delete(app);
  s.grants[group] = [...now];
}
export function setManaged(cfg, server, on) {
  if (on) cfg.servers[server] ||= { grants: {} };
  else delete cfg.servers[server];
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const cfg = loadToolApps();
  const agents = fs.readdirSync(path.join(ROOT, 'claude-config/dot-claude/agents')).map((f) => f.replace(/\.md$/, '')).sort();
  for (const s of overview(ROOT, cfg, agents, [])) {
    console.log(`\n${s.name}: ${s.known} tools in ${s.apps.length} apps, about ${s.totalTokens.toLocaleString()} tokens if an agent had them all`);
    for (const a of s.perAgent.filter((x) => x.apps.length)) console.log(`  ${a.agent.padEnd(26)} ${a.apps.join(', ')}  (about ${a.tokens.toLocaleString()} tokens a step)`);
  }
}
