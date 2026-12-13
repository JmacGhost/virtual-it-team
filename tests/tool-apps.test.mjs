import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as A from '../scripts/tool-apps.mjs';
import { createSettings } from '../office/settings.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-apps-'));
  fs.mkdirSync(path.join(dir, 'config/tool-catalog'), { recursive: true });
  const tools = [['verify-login', 100], ['list-users', 1000], ['list-groups', 1200], ['list-chat-messages', 1300], ['list-mail-messages', 1500], ['search-sharepoint-sites', 1100]];
  fs.writeFileSync(path.join(dir, 'config/tool-catalog/ms365.json'), JSON.stringify({ tools: tools.map(([name, tokens]) => ({ name, tokens })) }));
  fs.mkdirSync(path.join(dir, 'data/tool-catalog'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data/tool-catalog/vendor.json'), JSON.stringify({ tools: [{ name: 'list_alerts', tokens: 500 }, { name: 'close_alert', tokens: 600 }, { name: 'list_devices', tokens: 700 }] }));
  return dir;
}

test('apps: Microsoft 365 tools fall into apps you would recognise', () => {
  const cat = JSON.parse(fs.readFileSync(path.join(root, 'config/tool-catalog/ms365.json'), 'utf8')).tools;
  const apps = Object.fromEntries(A.groupIntoApps(cat).map((a) => [a.id, a.tools.map((t) => t.name)]));
  assert.equal(Object.values(apps).flat().length, cat.length, 'every tool is in exactly one app');
  assert.ok(apps['shared-mail'].includes('get-shared-mailbox-message'));
  assert.ok(apps['teams-chat'].includes('list-chat-messages'));
  assert.ok(apps['teams-channels'].includes('list-channel-messages'));
  assert.ok(apps.users.includes('list-users') && apps.users.includes('get-user-manager'));
  assert.ok(apps.groups.includes('list-group-members'));
  assert.ok(apps.calendar.includes('find-meeting-times'), 'finding a meeting time is calendar, not recordings');
  assert.ok(apps.other.includes('list-supported-languages'), '"supported" is not a network port');
  assert.equal(apps.network, undefined);
});

test('apps: on Microsoft 365 an agent in a group gets exactly its apps; others keep what they had', () => {
  const dir = sandbox();
  const cfg = { groups: { hd: { name: 'Help Desk', agents: ['help-desk-lead'] } }, servers: { ms365: { grants: { hd: ['sign-in', 'users'] } } } };
  const { line, changes } = A.applyToTools('Read, mcp__servicedesk__*, mcp__ms365__*', 'help-desk-lead', cfg, { root: dir });
  assert.equal(line, 'Read, mcp__servicedesk__*, mcp__ms365__verify-login, mcp__ms365__list-users');
  assert.deepEqual(changes.ms365, { tools: 2, tokens: 1100 });
  // an agent in no group with ticks here is left as it is
  assert.equal(A.applyToTools('Read, mcp__ms365__list-groups', 'help-desk-triage', cfg, { root: dir }).line, 'Read, mcp__ms365__list-groups');
  // a group with every tick removed still counts: its agents get nothing from the server
  const none = { ...cfg, servers: { ms365: { grants: { hd: [] } } } };
  assert.equal(A.applyToTools('Read, mcp__ms365__*', 'help-desk-lead', none, { root: dir }).line, 'Read');
  // a server that isn't split, or one the install left out (Okta), is left alone
  assert.equal(A.applyToTools('mcp__ms365__*', 'help-desk-lead', { groups: cfg.groups, servers: {} }, { root: dir }).line, 'mcp__ms365__*');
  assert.equal(A.applyToTools('Read', 'help-desk-lead', cfg, { root: dir, present: new Set() }).line, 'Read');
});

test('apps: servers whose tools start with a thing are grouped by that word', () => {
  const t = (n) => n.split(' ').map((name) => ({ name, tokens: 10 }));
  const names = (tools) => Object.fromEntries(A.groupIntoApps(t(tools)).map((a) => [a.name, a.tools.map((x) => x.name)]));
  const hr = names('hr_get_person hr_get_new_hire hr_set_status firstbase_order_status firstbase_register identity_find_user');
  assert.deepEqual(hr.HR, ['hr_get_person', 'hr_get_new_hire', 'hr_set_status']);
  assert.deepEqual(hr.Firstbase, ['firstbase_order_status', 'firstbase_register']);
  // a prefix every tool shares is skipped, and alert / alerts are one app
  const sec = names('security_alerts security_alert security_alert_verdict security_status');
  assert.deepEqual(sec['Alerts and incidents'], ['security_alerts', 'security_alert', 'security_alert_verdict']);
  assert.deepEqual(sec['Status and stats'], ['security_status']);
});

test('apps: on a server you added, apps only narrow what the Access level gives', () => {
  const dir = sandbox();
  const cfg = { groups: { sec: { name: 'Security', agents: ['security-engineer'] } }, servers: { vendor: { grants: { sec: ['alerts'] } } } };
  // a viewer level gives list_alerts and list_devices; the alerts app keeps list_alerts only, and never adds close_alert
  const { line } = A.applyToTools('Read, mcp__vendor__list_alerts, mcp__vendor__list_devices', 'security-engineer', cfg, { root: dir });
  assert.equal(line, 'Read, mcp__vendor__list_alerts');
  assert.equal(A.applyToTools('Read, mcp__vendor__*', 'security-engineer', cfg, { root: dir }).line, 'Read, mcp__vendor__list_alerts, mcp__vendor__close_alert');
  assert.equal(A.applyToTools('Read', 'security-engineer', cfg, { root: dir }).line, 'Read', 'no level, no tools');
  // a tool the server gained after its tools were listed isn't in any app yet, so the agent keeps it
  assert.equal(A.applyToTools('Read, mcp__vendor__list_alerts, mcp__vendor__brand_new', 'security-engineer', cfg, { root: dir }).line, 'Read, mcp__vendor__list_alerts, mcp__vendor__brand_new');
});

test('apps: groups and ticks can be changed, and a removed group takes its ticks with it', () => {
  const cfg = { groups: {}, servers: {} };
  const id = A.setGroup(cfg, null, { name: 'Help Desk lookups', agents: ['help-desk-lead', 'help-desk-tech'] }, ['help-desk-lead', 'help-desk-tech']);
  assert.equal(id, 'help-desk-lookups');
  assert.throws(() => A.setGroup(cfg, null, { name: 'x', agents: ['nobody'] }, ['help-desk-lead']), /No agent called nobody/);
  A.setGrant(cfg, 'ms365', id, 'users', true);
  A.setGrant(cfg, 'ms365', id, 'mail', true);
  A.setGrant(cfg, 'ms365', id, 'mail', false);
  assert.deepEqual(cfg.servers.ms365.grants[id], ['users']);
  assert.throws(() => A.setGrant(cfg, 'ms365', id, 'made-up', true), /No app/);
  assert.deepEqual(A.appsFor(cfg, 'ms365', 'help-desk-tech'), ['users']);
  A.removeGroup(cfg, id);
  assert.deepEqual(cfg.servers.ms365.grants, {});
});

test('apps: the shipped setup gives the Help Desk Lead and Tech a small part of Microsoft 365', () => {
  const cfg = A.loadToolApps(root);
  const cat = A.loadCatalog(root, 'ms365');
  const all = cat.reduce((n, t) => n + t.tokens, 0);
  for (const agent of ['help-desk-lead', 'help-desk-tech']) {
    const tools = new Set(A.toolsFor(cfg, 'ms365', agent, cat));
    const size = cat.filter((t) => tools.has(t.name)).reduce((n, t) => n + t.tokens, 0);
    assert.ok(tools.has('list-users') && tools.has('list-group-members'));
    assert.ok(size < all / 5, `${agent} has ${size} of ${all} tokens`);
  }
  assert.deepEqual(A.toolsFor(cfg, 'ms365', 'help-desk-triage', cat), [], 'Triage still has no Microsoft 365 tools');
});

test('apps: Settings saves groups and ticks, and refuses a server whose tools are unknown', () => {
  const dir = sandbox();
  fs.cpSync(path.join(root, 'claude-config'), path.join(dir, 'claude-config'), { recursive: true });
  for (const f of ['config/extra-mcp-servers.json', 'config/connections.json', '.env.example']) fs.cpSync(path.join(root, f), path.join(dir, f));
  const s = createSettings({ root: dir, install: () => ({ ok: true, output: '' }) });
  s.saveToolGroup({ name: 'Security lookups', agents: ['security-engineer'] }, 'test');
  s.setToolAppsManaged({ server: 'vendor', on: true }, 'test');
  s.setToolGrant({ server: 'vendor', group: 'security-lookups', app: 'alerts', on: true }, 'test');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'config/tool-apps.json'), 'utf8'));
  assert.deepEqual(saved.servers.vendor.grants['security-lookups'], ['alerts']);
  assert.throws(() => s.setToolAppsManaged({ server: 'nothing-known', on: true }, 'test'), /List nothing-known's tools first/);
  const view = s.view().toolApps;
  assert.equal(view.groups[0].name, 'Security lookups');
  assert.ok(view.servers.some((x) => x.name === 'ms365' && x.known === 6));
});
