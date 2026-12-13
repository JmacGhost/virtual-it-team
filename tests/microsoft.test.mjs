import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createApps } from '../mcp/integrations/apps.mjs';
import { createNaming } from '../mcp/integrations/naming.mjs';
import { createHr } from '../mcp/integrations/lib.mjs';
import { createEntra } from '../mcp/microsoft/entra.mjs';
import { createChanges } from '../mcp/microsoft/changes.mjs';
import { decideChange } from '../mcp/servicedesk/change-decision.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configDir = path.join(root, 'config');
const KEYS = { MS_TENANT_ID: 't', MS_CLIENT_ID: 'c', MS_CLIENT_SECRET: 'top-secret' };

// a tiny Entra: groups, users, members
function fakeEntra() {
  const db = { users: [{ id: 'u1', displayName: 'Jermaine', userPrincipalName: 'jermaine@real.example', accountEnabled: true }], groups: [], members: {}, writes: [], roles: ['Group.Create', 'GroupMember.ReadWrite.All', 'User.Read.All'] };
  const res = (status, j) => ({ ok: status < 300, status, json: async () => j, text: async () => (j ? JSON.stringify(j) : '') });
  const fetchImpl = async (url, o) => {
    if (url.includes('/oauth2/')) return res(200, { access_token: `h.${Buffer.from(JSON.stringify({ roles: db.roles })).toString('base64url')}.s`, expires_in: 3600 });
    const p = decodeURIComponent(url.replace('https://graph.microsoft.com/v1.0', '')), b = o.body ? JSON.parse(o.body) : null; let m;
    if (o.method !== 'GET') db.writes.push([o.method, p, b]);
    if (o.method === 'POST' && p === '/groups') { const g = { id: `g${db.groups.length + 1}`, groupTypes: [], ...b }; db.groups.push(g); db.members[g.id] = []; return res(201, g); }
    if ((m = p.match(/^\/groups\/(\w+)\/members\/\$ref/))) { const id = b['@odata.id'].split('/').pop(); if (db.members[m[1]].includes(id)) return res(400, { error: { message: 'One or more added object references already exist' } }); db.members[m[1]].push(id); return res(204); }
    if ((m = p.match(/^\/groups\/(\w+)\/members\/(\w+)\/\$ref/))) { db.members[m[1]] = db.members[m[1]].filter((x) => x !== m[2]); return res(204); }
    if (o.method === 'DELETE' && (m = p.match(/^\/groups\/(\w+)$/))) { if (!db.groups.some((g) => g.id === m[1])) return res(404, { error: { message: 'gone' } }); db.groups = db.groups.filter((g) => g.id !== m[1]); return res(204); }
    if ((m = p.match(/^\/groups\/(\w+)\/members\?/))) return res(200, { value: (db.members[m[1]] || []).map((id) => db.users.find((u) => u.id === id)) });
    if ((m = p.match(/^\/groups\/(\w+)\?/)) && !db.groups.some((g) => g.id === m[1])) return res(404, { error: { message: 'gone' } });
    if ((m = p.match(/^\/groups\?.*displayName eq '((?:[^']|'')*)'/))) return res(200, { value: db.groups.filter((g) => g.displayName.toLowerCase() === m[1].replace(/''/g, "'").toLowerCase()) });
    if ((m = p.match(/^\/groups\/(\w+)\?/))) return res(200, db.groups.find((g) => g.id === m[1]));
    if ((m = p.match(/^\/users\/([^?]+)\?/))) { const u = db.users.find((x) => x.userPrincipalName === m[1]); return u ? res(200, u) : res(404, { error: { message: 'no' } }); }
    if (p.startsWith('/users?')) return res(200, { value: [] });
    return res(500, { error: { message: `unexpected ${o.method} ${p}` } });
  };
  return { db, fetchImpl };
}
function setup() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-ms-'));
  const env = { ...KEYS, VIT_NAME_PREFIX: 'acme' }, sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') }), { db, fetchImpl } = fakeEntra();
  const entra = createEntra({ env, fetchImpl }), { raiseChange, finish } = createApps({ env, dataDir: d, configDir, sd, hr: createHr({ env, dataDir: d }) });
  const t = sd.createTicket({ summary: 'Group please', requester: 'jermaine@real.example' });
  return { d, sd, db, entra, t, c: createChanges({ dataDir: d, entra, naming: createNaming(env, configDir), sd, raiseChange, finish }) };
}
const ok = (sd, id) => decideChange(sd, id, { by: 'Senior IT (jermaine)' });

test('Microsoft: a group is created only after senior IT approved it, once, exactly as approved', async () => {
  const { sd, db, c, t } = setup();
  await assert.rejects(c.request({ ticket_id: t.id, action: 'create_group', group: 'Finance Team', reason: 'x' }), /naming rules/);
  const r = await c.request({ ticket_id: t.id, action: 'create_group', group: 'acme-dept-finance', owner: 'jermaine@real.example', reason: 'New team' });
  assert.match(sd.getTicket(r.change).description, /THIS IS REAL[\s\S]*acme-dept-finance[\s\S]*Jermaine/);
  assert.equal((await c.request({ ticket_id: t.id, action: 'create_group', group: 'acme-dept-finance', reason: 'again' })).change, r.change);
  await assert.rejects(c.apply({ change_id: r.change }), /hasn't decided/);
  assert.equal(db.writes.length, 0, 'nothing is written to Microsoft before the approval');
  await ok(sd, r.change);
  assert.equal((await c.apply({ change_id: r.change })).result, 'created');
  assert.equal((await c.apply({ change_id: r.change })).already_done, true);
  assert.equal(db.writes.length, 1);
  assert.deepEqual(db.writes[0][2]['owners@odata.bind'], ['https://graph.microsoft.com/v1.0/users/u1']);
  assert.equal(sd.getTicket(r.change).status, 'resolved');
});

test('Microsoft: a group is deleted only after senior IT approved it, and only once', async () => {
  const { sd, db, c, t } = setup();
  db.groups.push({ id: 'g9', displayName: 'acme-app-old-users', groupTypes: [] }); db.members.g9 = ['u1'];
  const r = await c.request({ ticket_id: t.id, action: 'delete_group', group: 'acme-app-old-users', reason: 'App retired' });
  assert.match(sd.getTicket(r.change).description, /delete the group acme-app-old-users[\s\S]*1 member[\s\S]*Deleted groups/);
  await assert.rejects(c.apply({ change_id: r.change }), /hasn't decided/);
  assert.equal(db.writes.length, 0, 'nothing is deleted before the approval');
  await ok(sd, r.change);
  assert.match((await c.apply({ change_id: r.change })).result, /^deleted/);
  assert.equal(db.groups.length, 0);
  assert.equal((await c.apply({ change_id: r.change })).already_done, true);
  assert.equal(db.writes.filter((w) => w[0] === 'DELETE').length, 1);
  await assert.rejects(c.request({ ticket_id: t.id, action: 'delete_group', group: 'acme-app-old-users', reason: 'x' }), /no group called/);
});

test('Microsoft: adding and removing one person; rejected and unrelated changes do nothing', async () => {
  const { sd, db, c, t, d } = setup();
  db.groups.push({ id: 'g1', displayName: 'acme-dept-finance', groupTypes: [] }); db.members.g1 = [];
  await assert.rejects(c.request({ ticket_id: t.id, action: 'add_member', group: 'acme-dept-finance', person: 'maya.patel@contoso.com', reason: 'x' }), /isn't in Entra/);
  const no = await c.request({ ticket_id: t.id, action: 'add_member', group: 'acme-dept-finance', person: 'jermaine@real.example', reason: 'x' });
  await decideChange(sd, no.change, { by: 'Senior IT', reject: 'Not yet' });
  await assert.rejects(c.apply({ change_id: no.change }), /Not yet/);
  const other = sd.createTicket({ summary: 'Change request: other', requester: 'it', type: 'change' }); await ok(sd, other.id);
  await assert.rejects(c.apply({ change_id: other.id }), /isn't a Microsoft change/);
  assert.equal(db.writes.length, 0);
  const add = await c.request({ ticket_id: t.id, action: 'add_member', group: 'acme-dept-finance', person: 'jermaine@real.example', reason: 'x' }); await ok(sd, add.change);
  assert.equal((await c.apply({ change_id: add.change })).result, 'added'); assert.deepEqual(db.members.g1, ['u1']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'access-log.json'))).granted[0].approved_by, 'Senior IT (jermaine)');
  const rm = await c.request({ ticket_id: t.id, action: 'remove_member', group: 'acme-dept-finance', person: 'jermaine@real.example', reason: 'x' }); await ok(sd, rm.change);
  await c.apply({ change_id: rm.change }); assert.deepEqual(db.members.g1, []);
});

test('Microsoft: groups that sign people in to the office, give admin roles or fill themselves are left to a person', async () => {
  const { db, c, t, d } = setup();
  db.groups.push({ id: 'g1', displayName: 'VIT Senior IT', groupTypes: [] }, { id: 'g2', displayName: 'Admins', groupTypes: [], isAssignableToRole: true }, { id: 'g3', displayName: 'Auto', groupTypes: ['DynamicMembership'] });
  fs.writeFileSync(path.join(d, 'sso.json'), JSON.stringify({ roles: [{ group: 'g1', role: 'senior-it' }] }));
  const ask = (group) => c.request({ ticket_id: t.id, action: 'add_member', group, person: 'jermaine@real.example', reason: 'x' });
  await assert.rejects(ask('VIT Senior IT'), /Only a person/); await assert.rejects(ask('Admins'), /admin roles/); await assert.rejects(ask('Auto'), /rule/); await assert.rejects(ask('Nope'), /no group/);
});

test('Microsoft: status says what is missing, and the secret never comes back', async () => {
  const { db, entra } = setup(); db.roles = ['User.Read.All', 'Directory.ReadWrite.All'];
  const s = await entra.status();
  assert.deepEqual(s.missing_permissions, ['Group.Create', 'GroupMember.ReadWrite.All']); assert.deepEqual(s.more_than_needed, ['Directory.ReadWrite.All']);
  assert.ok(!JSON.stringify(s).includes('top-secret'));
  const bad = createEntra({ env: KEYS, fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error_description: 'AADSTS7000215: Invalid client secret provided.\r\nTrace ID: x' }) }) });
  await assert.rejects(bad.status(), (e) => /Invalid client secret/.test(e.message) && !/Trace|top-secret/.test(e.message));
});

test('Microsoft: the server starts, matches the tools in Settings, is off by default and says which keys it needs', async (t) => {
  const s = JSON.parse(fs.readFileSync(path.join(configDir, 'extra-mcp-servers.json'), 'utf8')).servers.microsoft;
  assert.equal(s.enabled, false);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-ms-')), c = new Client({ name: 'test', version: '1' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, s.args[0])], env: { PATH: process.env.PATH, SERVICEDESK_DATA_DIR: d, SERVICEDESK_KB_DIR: path.join(d, 'kb') } })); t.after(() => c.close());
  assert.deepEqual((await c.listTools()).tools.map((x) => x.name).sort(), [...s.tools.viewer, ...s.tools.editor].sort());
  assert.deepEqual(JSON.parse((await c.callTool({ name: 'ms_status', arguments: {} })).content[0].text).missing_keys, Object.keys(KEYS));
});
