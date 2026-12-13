#!/usr/bin/env node
// Apps within an MCP server, and role groups that may use them (config/tool-apps.json).
// A server with many tools (Microsoft 365 has 190) is split into apps: Users, Groups, Mail, Teams…
// A role group is a set of agents. For each server you tick which apps each group may use; an agent
// gets the tools of every app its groups may use, and nothing else from that server.
// Every tool an agent can use is re-read on every step, so fewer apps means fewer tokens.
//   npm run tool-apps            what each agent gets on each server, with its size in tokens
// Only servers listed under "servers" are split this way, and only for agents in a group with ticks there.
// Except on Microsoft 365 (read-only), apps only narrow what the agent's role file and Access level already
// give it: they never add a tool.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { current } from '../mcp/servicedesk/agents.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfgPath = (root) => path.join(root, 'config/tool-apps.json');
// tools listed on this machine go in data/tool-catalog (not in git); config/tool-catalog ships a starting list
const catPath = (root, server) => path.join(root, 'data/tool-catalog', `${server}.json`);
const shippedPath = (root, server) => path.join(root, 'config/tool-catalog', `${server}.json`);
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
  ['sessions', 'Remote sessions', /(^|[-_])sessions?([-_]|$)/],
  ['changes', 'Change requests', /(^|[-_])changes?([-_]|$)/],
  ['status', 'Status and stats', /(^|[-_])(status|stats|health)([-_]|$)/],
  ['tickets', 'Tickets and requests', /(^|[-_])(tickets?|issues?|requests?|cases?)([-_]|$)/],
  ['network', 'Sites and network', /(^|[-_])(sites?|networks?|wifi|wlans?|switch(es)?|firewalls?|vlans?|ports?)([-_]|$)/],
  ['other', 'Other', /./],
];

const VERBS = new Set(['get', 'list', 'search', 'find', 'create', 'update', 'delete', 'remove', 'add', 'set', 'send', 'run', 'start', 'stop', 'end', 'read', 'write', 'check', 'query', 'fetch', 'download', 'upload', 'parse', 'verify', 'request', 'apply', 'close', 'open', 'assign', 'approve', 'resolve', 'post', 'put', 'patch', 'make', 'new', 'enable', 'disable', 'lock', 'unlock', 'reset', 'copilot']);
const NICE = { hr: 'HR', kb: 'Knowledge base', app: 'Apps', apps: 'Apps', identity: 'Identity', firstbase: 'Firstbase', workflow: 'Workflows', servicedesk: 'Service desk', m365: 'Microsoft 365', ms: 'Microsoft', okta: 'Okta', google: 'Google', jamf: 'Jamf', intune: 'Intune', brain: 'Team brain', asset: 'Assets', integration: 'Status', handoff: 'Handoffs', workflow: 'Workflows', integrations: 'Status', sso: 'SSO', jira: 'Jira', remote: 'Remote sessions' };
const parts = (n) => String(n).toLowerCase().split(/[_\-.:/]+/).filter(Boolean);

/**
 * [{ id, name, tools: [{ name, tokens }], tokens }], empty apps left out.
 * Names that start with an action (list-users, get-chat) go by APP_RULES. Names that start with a thing
 * (hr_get_person, firstbase_order_status) go by that first word when two or more tools share it.
 * A prefix every tool shares (servicedesk_…) is skipped first.
 */
export function groupIntoApps(tools) {
  const split = tools.map((t) => parts(t.name));
  const firsts = split.map((p) => p[0]);
  const top = firsts.sort().reduce((a, x, i, arr) => (arr.filter((y) => y === x).length > a.n ? { x, n: arr.filter((y) => y === x).length } : a), { x: '', n: 0 });
  const skip = tools.length > 2 && top.n >= tools.length * 0.6 ? top.x : '';
  const head = (t) => { const p = parts(t.name); return (skip && p[0] === skip && p.length > 1 ? p.slice(1) : p)[0]; };
  const one = (w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w); // alerts and alert are one app
  const named = (w) => APP_RULES.find(([id, , re]) => id !== 'other' && re.test(w)); // a word an app already covers joins it
  const count = {};
  for (const t of tools) { const h = one(head(t)); if (!VERBS.has(h) && !named(h)) count[h] = (count[h] || 0) + 1; }
  const apps = new Map(APP_RULES.map(([id, name]) => [id, { id, name, tools: [], tokens: 0 }]));
  const byWord = new Map();
  for (const t of tools) {
    const h = one(head(t));
    let app;
    if (!VERBS.has(h) && named(h)) app = apps.get(named(h)[0]);
    else if (!VERBS.has(h) && count[h] >= 2) {
      if (!byWord.has(h)) byWord.set(h, { id: `w-${h}`, name: NICE[h] || h.charAt(0).toUpperCase() + h.slice(1), tools: [], tokens: 0 });
      app = byWord.get(h);
    } else {
      const lower = String(t.name).toLowerCase();
      app = apps.get(APP_RULES.find(([, , re]) => re.test(lower))[0]);
    }
    app.tools.push(t);
    app.tokens += t.tokens || 0;
  }
  const other = apps.get('other'); apps.delete('other');
  return [...apps.values(), ...[...byWord.values()].sort((a, b) => a.name.localeCompare(b.name)), other].filter((a) => a.tools.length);
}

export function loadToolApps(root = ROOT) {
  const f = cfgPath(root);
  const j = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  const groups = Object.fromEntries(Object.entries(j.groups || {}).map(([k, g]) => [k, Array.isArray(g.agents) ? { ...g, agents: [...new Set(g.agents.map(current))] } : g]));
  return { ...j, groups, servers: j.servers || {} };
}
export function saveToolApps(root, cfg) {
  fs.writeFileSync(cfgPath(root), JSON.stringify(cfg, null, 2) + '\n');
}

/** the tools a server was last seen to have: [{ name, tokens, description? }] */
export function loadCatalog(root, server) {
  const f = [catPath(root, server), shippedPath(root, server)].find((x) => fs.existsSync(x));
  return f ? JSON.parse(fs.readFileSync(f, 'utf8')).tools || [] : [];
}
/** found = tools as the server lists them; tokens = the size of the tool's whole definition, about 3 characters a token */
export function saveCatalog(root, server, found, from = '') {
  fs.mkdirSync(path.dirname(catPath(root, server)), { recursive: true });
  const tools = found.map((t) => ({ name: t.name, tokens: t.tokens || Math.round(JSON.stringify(t).length / 3), description: String(t.description || '').slice(0, 200) }));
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

// Microsoft 365 is read-only, so ticking one of its apps may give an agent tools it didn't have.
// On every other server, apps only narrow what the agent already has (its role file and Access level).
export const ADDABLE = new Set(['ms365']);

/** an agent is governed on a server once one of its groups has a row of ticks there (even an empty one) */
export const governed = (cfg, server, agent) => groupsOf(cfg, agent).some((g) => (cfg.servers[server]?.grants || {})[g]);

const mineOf = (server) => (t) => t === `mcp__${server}` || t.startsWith(`mcp__${server}__`);
/** the tool names on one server that a tools list gives, given the server's known tools */
export function namesOn(server, list, catalog) {
  const had = list.filter(mineOf(server));
  if (had.some((t) => t === `mcp__${server}` || t === `mcp__${server}__*`)) return catalog.map((t) => t.name);
  return had.map((t) => t.slice(`mcp__${server}__`.length));
}

/**
 * Rewrites one agent's "tools:" list for the servers split into apps.
 * Returns { line, changes: { server: { tools, tokens } } }. Agents in no group with ticks on a server keep what they had.
 */
export function applyToTools(toolsLine, agent, cfg, { root = ROOT, addable = ADDABLE, present = null } = {}) {
  let list = String(toolsLine).split(',').map((s) => s.trim()).filter(Boolean);
  const changes = {};
  for (const server of Object.keys(cfg.servers)) {
    if (present && !present.has(server)) continue;
    if (!governed(cfg, server, agent)) continue;
    const catalog = loadCatalog(root, server);
    if (!catalog.length) continue; // nothing known about it yet: leave the agent as it is
    const known = new Set(catalog.map((t) => t.name));
    const had = namesOn(server, list, catalog);
    list = list.filter((t) => !mineOf(server)(t));
    let tools = toolsFor(cfg, server, agent, catalog);
    if (!addable.has(server)) {
      const level = new Set(had);
      // a tool the server has gained since its tools were listed isn't in any app yet: the agent keeps it
      tools = [...tools.filter((t) => level.has(t)), ...had.filter((t) => !known.has(t))];
    }
    const sizes = new Map(catalog.map((t) => [t.name, t.tokens || 0]));
    list.push(...tools.map((t) => `mcp__${server}__${t}`));
    changes[server] = { tools: tools.length, tokens: tools.reduce((n, t) => n + (sizes.get(t) || 0), 0) };
  }
  return { line: list.join(', '), changes };
}

/**
 * What the page shows for each server: its apps, who may use them, and what each agent has there now.
 * lines = agent -> its tools list before apps are applied (role file + Access level).
 */
export function overview(root, cfg, agents, servers, { lines = {}, addable = ADDABLE } = {}) {
  return [...new Set([...servers, ...Object.keys(cfg.servers)])].map((name) => {
    const catalog = loadCatalog(root, name);
    const apps = groupIntoApps(catalog).map((a) => ({ id: a.id, name: a.name, tokens: a.tokens, tools: a.tools.map((t) => ({ name: t.name, tokens: t.tokens || 0, description: t.description || '' })) }));
    const managed = !!cfg.servers[name];
    const sizes = new Map(catalog.map((t) => [t.name, t.tokens || 0]));
    const perAgent = agents.map((agent) => {
      const line = managed ? applyToTools(lines[agent] || '', agent, { ...cfg, servers: { [name]: cfg.servers[name] } }, { root, addable }).line : (lines[agent] || '');
      const names = namesOn(name, line.split(',').map((x) => x.trim()), catalog);
      return { agent, apps: managed ? appsFor(cfg, name, agent) : [], governed: managed && governed(cfg, name, agent), tools: names.length, tokens: names.reduce((n, t) => n + (sizes.get(t) || 0), 0) };
    }).filter((a) => a.tools || a.governed);
    return { name, managed, addable: addable.has(name), known: catalog.length, totalTokens: apps.reduce((n, a) => n + a.tokens, 0), apps, grants: cfg.servers[name]?.grants || {}, perAgent };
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
export function setGrant(cfg, server, group, app, on, validApps = APP_RULES.map(([id]) => id)) {
  if (!cfg.groups[group]) throw new Error(`No group called ${group}`);
  if (!validApps.includes(app)) throw new Error(`No app called ${app}`);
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
  const lines = Object.fromEntries(agents.map((a) => [a, (fs.readFileSync(path.join(ROOT, `claude-config/dot-claude/agents/${a}.md`), 'utf8').match(/^tools: (.*)$/m) || [])[1] || '']));
  const catalogs = [...new Set(['data/tool-catalog', 'config/tool-catalog'].flatMap((d) => (fs.existsSync(path.join(ROOT, d)) ? fs.readdirSync(path.join(ROOT, d)) : [])).map((f) => f.replace(/\.json$/, '')))];
  for (const s of overview(ROOT, cfg, agents, catalogs, { lines })) {
    console.log(`\n${s.name}${s.managed ? ' (split into apps)' : ''}: ${s.known} tools in ${s.apps.length} apps, about ${s.totalTokens.toLocaleString()} tokens if an agent had them all`);
    for (const a of s.perAgent) console.log(`  ${a.agent.padEnd(26)} ${a.tools} tools, about ${a.tokens.toLocaleString()} tokens a step${a.apps.length ? `  (${a.apps.join(', ')})` : ''}`);
  }
}
