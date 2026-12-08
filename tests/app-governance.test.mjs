import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createHr, createIdentity } from '../mcp/integrations/lib.mjs';
import { createApps, appsView } from '../mcp/integrations/apps.mjs';
import { createSso } from '../mcp/integrations/sso.mjs';
import { decideChange } from '../mcp/servicedesk/change-decision.mjs';
import { createGateway } from '../chat/gateway.mjs';
import { retire } from '../scripts/brain.mjs';
import { findTicketWork } from '../mcp/servicedesk/conversation.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configDir = path.join(root, 'config');
const MAYA = 'maya.patel@contoso.com', AMIR = 'amir.hassan@contoso.com', ZARA = 'zara.ahmed@contoso.com';
const SAML = { protocol: 'saml', saml: { acs_url: 'https://www.figma.com/saml/TENANT-ID/consume', entity_id: 'https://www.figma.com/saml/TENANT-ID' } };

async function world(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-gov-'));
  for (const rel of ['hr/people.json', 'mock/m365.json']) { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.copyFileSync(path.join(root, 'data-examples', rel), path.join(d, rel)); }
  const env = { PATH: process.env.PATH, SERVICEDESK_DATA_DIR: d, SERVICEDESK_KB_DIR: path.join(d, 'kb'), VIT_CONFIG_DIR: configDir, VIT_NAME_PREFIX: 'acme', VIT_COMPANY_DOMAIN: 'contoso.com', VIT_OFFICE_URL: 'http://127.0.0.1:9', OFFICE_URL: 'http://127.0.0.1:9' };
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const hr = createHr({ env, dataDir: d });
  const connect = async (file) => {
    const c = new Client({ name: 'test', version: '1' });
    await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, file)], env }));
    t.after(() => c.close());
    return async (name, args = {}) => { const r = await c.callTool({ name, arguments: args }); const text = r.content[0].text; if (r.isError) throw new Error(text); return JSON.parse(text); };
  };
  return { d, env, sd, hr, idp: createIdentity({ env, dataDir: d, configDir, hrLookup: (e) => hr.getPerson(e) }), gw: createGateway({ env: {}, sd, dataDir: d, fetchImpl: async () => ({ ok: true }) }), call: await connect('mcp/integrations/server.mjs'), desk: () => connect('mcp/servicedesk/server.mjs') };
}
const setHr = (d, email, patch) => { const f = path.join(d, 'hr/people.json'); fs.writeFileSync(f, JSON.stringify(JSON.parse(fs.readFileSync(f)).map((p) => (p.work_email === email ? { ...p, ...patch } : p)))); };
const propose = (w, id, more = {}) => w.call('app_propose', { ticket_id: id, app_name: 'Figma', owner: AMIR, description: 'Design tool', reason: 'Maya needs it for UI work', ...more });
const approve = (w, id) => decideChange(w.sd, id, { by: 'Senior IT (jermaine)' });
async function live(w) {
  const t = w.sd.createTicket({ summary: 'Figma please', requester: MAYA }); w.sd.updateTicket(t.id, { status: 'in_progress', assignee: 'help-desk-access-manager' });
  await approve(w, (await propose(w, t.id)).change);
  const s = await w.call('sso_stage_app', { ticket_id: t.id, app_name: 'Figma', ...SAML });
  await w.gw.handleInbound({ from: AMIR, text: 'test pass' });
  await approve(w, (await w.call('sso_request_release', { app: 'Figma' })).change);
  return { t, s, rel: await w.call('sso_release', { app: 'Figma' }) };
}

test('new app, start to finish: owner named, senior IT approves twice, the owner tests and then approves access', async (t) => {
  const w = await world(t);
  const a = await w.gw.handleInbound({ from: MAYA, text: 'Can I get Figma?' }), id = a.ticket.id;
  w.sd.updateTicket(id, { status: 'in_progress', assignee: 'help-desk-access-manager' });
  await assert.rejects(w.call('sso_stage_app', { ticket_id: id, app_name: 'Figma', ...SAML }), /app_propose/);
  await assert.rejects(propose(w, id, { owner: MAYA }), /can't also own it/);
  await assert.rejects(propose(w, id, { owner: 'alex.morgan@contoso.com' }), /HR status is "hired"/);
  await assert.rejects(propose(w, id, { owner: 'nobody@contoso.com' }), /No one matching/);

  const p = await propose(w, id);
  assert.match(w.sd.getTicket(p.change).description, /Owner: Amir Hassan/);
  await assert.rejects(w.call('sso_stage_app', { ticket_id: id, app_name: 'Figma', ...SAML }), /hasn't decided/);
  // a second person asking joins the queue instead of raising a second change
  const t2 = w.sd.createTicket({ summary: 'Figma for me too', requester: ZARA }); w.sd.updateTicket(t2.id, { status: 'in_progress' });
  assert.equal((await propose(w, t2.id)).already_in_progress, true);

  await approve(w, p.change);
  const s = await w.call('sso_stage_app', { ticket_id: id, app_name: 'Figma', ...SAML });
  assert.equal(w.sd.getTicket(p.change).status, 'resolved', 'the first change closes once its work is done');
  assert.equal(w.sd.getTicket(s.ticket).requester, AMIR, 'the owner tests on their own ticket');
  assert.notEqual(s.ticket, id);
  await w.gw.deliverReplies();
  assert.match(fs.readdirSync(path.join(w.d, 'chat')).map((f) => fs.readFileSync(path.join(w.d, 'chat', f), 'utf8')).join(''), /named as the owner of Figma/);

  await assert.rejects(w.call('sso_request_release', { app: 'Figma' }), /Waiting for amir/);
  w.sd.addComment(id, { body: 'test passed', author: `user:${MAYA}` });
  await assert.rejects(w.call('sso_request_release', { app: 'Figma' }), /Waiting for amir/);
  for (const no of ['the test did not pass', "It didn't pass", 'test isn’t passing']) { w.sd.addComment(s.ticket, { body: no, author: `user:${AMIR}` }); await assert.rejects(w.call('sso_request_release', { app: 'Figma' }), /Waiting for amir/); await new Promise((f) => setTimeout(f, 3)); }
  const said = await w.gw.handleInbound({ from: AMIR, text: 'Test passed, all good' });
  assert.equal(said.ticket.id, s.ticket);
  assert.equal((await findTicketWork(w.sd, { tickets: [id, t2.id], replies: {} })).find((x) => x.ticket.id === s.ticket).agent, 'help-desk-access-manager');

  // an unrelated approved change on the owner's ticket is not a release approval
  const other = w.sd.createTicket({ summary: 'Change request: something else', requester: 'it', type: 'change' });
  w.sd.updateTicket(other.id, { approval_needed: true, meta: { change: { related_ticket: s.ticket } } }); await approve(w, other.id);
  await assert.rejects(w.call('sso_release', { app: 'Figma' }), /sso_request_release/);
  const rc = await w.call('sso_request_release', { app: 'Figma' });
  await assert.rejects(w.call('sso_release', { app: 'Figma' }), /Waiting for senior IT/);
  await approve(w, rc.change);
  const rel = await w.call('sso_release', { app: 'Figma' });
  assert.equal(rel.owner, AMIR); assert.deepEqual(rel.groups, ['acme-app-figma-users']);
  assert.ok(w.sd.listSubtasks(s.project).every((x) => x.status === 'resolved'));
  assert.equal(w.sd.getTicket(rc.change).status, 'resolved');

  // both waiting requests carried on by themselves, with the owner as approver; nobody has access yet
  assert.deepEqual(rel.waiting_requests.map((x) => [x.ticket, x.approver]), [[id, AMIR], [t2.id, AMIR]]);
  assert.match(w.sd.getTicket(id).comments.at(-1).body, /asked Amir Hassan, who owns it/);
  assert.ok(!(await w.idp.findUser(MAYA)).groups.includes('acme-app-figma-users'));
  await assert.rejects(w.call('access_grant', { ticket_id: id }), /Not approved/);
  await w.gw.handleInbound({ from: AMIR, text: 'approve', ticket_id: id });
  await w.call('access_grant', { ticket_id: id });
  assert.ok((await w.idp.findUser(MAYA)).groups.includes('acme-app-figma-users'));
  assert.equal((await w.call('access_list_requestable')).find((x) => x.name === 'Figma').approver, AMIR);

  // senior IT sees all of it
  const v = (await appsView({ dataDir: w.d, configDir, sd: w.sd, hr: w.hr })).apps[0];
  assert.deepEqual([v.status, v.owner, v.group, v.needs_you.length], ['released', AMIR, 'acme-app-figma-users', 0]);
  assert.deepEqual(v.access.map((x) => [x.person, x.approved_by, x.ticket]), [[MAYA, AMIR, id]]);
  assert.equal(v.history.filter((h) => h.by === 'Senior IT (jermaine)').length, 2);
});

test('an app already in use: senior IT approves the group and owner once, and the group is created', async (t) => {
  const w = await world(t);
  const tk = w.sd.createTicket({ summary: 'Create a new group please for jira access', requester: 'senior@it.example' });
  const p = await w.call('app_propose', { ticket_id: tk.id, app_name: 'Jira Service Desk', owner: AMIR, setup: 'group', for_requester: false, description: 'IT tickets', reason: 'Access group' });
  assert.match(w.sd.getTicket(p.change).description, /acme-app-jira-service-desk-users/);
  await assert.rejects(w.call('app_create_group', { app_name: 'Jira Service Desk' }), /hasn't decided/);
  await approve(w, p.change);
  await assert.rejects(w.call('sso_stage_app', { ticket_id: tk.id, app_name: 'Jira Service Desk', ...SAML }), /app_create_group/);
  const g = await w.call('app_create_group', { app_name: 'Jira Service Desk' });
  assert.deepEqual([g.group, g.owner, g.simulated, g.waiting_requests.length], ['acme-app-jira-service-desk-users', AMIR, true, 0]);
  assert.equal(w.sd.getTicket(p.change).status, 'resolved');
  const ask = w.sd.createTicket({ summary: 'Jira', requester: MAYA });
  assert.equal((await w.call('access_request_approval', { ticket_id: ask.id, requester: MAYA, access: 'Jira Service Desk' })).approver, AMIR);
  // approved for a test-first setup is not approved for a group on its own
  await approve(w, (await propose(w, ask.id)).change);
  await assert.rejects(w.call('app_create_group', { app_name: 'Figma' }), /sso_stage_app/);
});

test('team brain: a retired lesson is kept but agents no longer see it', async (t) => {
  const w = await world(t), desk = await w.desk();
  const l = await desk('servicedesk_brain_learn', { title: 'Figma needs a human admin', lesson: 'A human must add it', by: 'help-desk-access-manager' });
  assert.equal((await desk('servicedesk_brain_recall', { query: 'figma' })).lessons.length, 1);
  assert.throws(() => retire(l.id, {}, w.env), /--why/);
  retire(l.id, { why: 'Agents do this now' }, w.env);
  assert.equal((await desk('servicedesk_brain_recall', { query: 'figma' })).lessons.length, 0);
  assert.match(fs.readFileSync(path.join(w.d, 'kb/brain', `${l.id}.md`), 'utf8'), /A human must add it[\s\S]*retired by a person: Agents do this now/);
});

test('a rejected app is never set up, and can be proposed again with another owner', async (t) => {
  const w = await world(t);
  const tk = w.sd.createTicket({ summary: 'Figma', requester: MAYA });
  const p = await propose(w, tk.id);
  assert.equal((await appsView({ dataDir: w.d, configDir, sd: w.sd, hr: w.hr })).apps[0].needs_you[0].id, p.change);
  await decideChange(w.sd, p.change, { by: 'Senior IT', reject: 'Design should own it' });
  await assert.rejects(w.call('sso_stage_app', { ticket_id: tk.id, app_name: 'Figma', ...SAML }), /Design should own it/);
  const again = await propose(w, tk.id, { owner: ZARA });
  assert.notEqual(again.change, p.change); assert.equal(again.owner, ZARA);
});

test('an approval only counts for the owner on the change request', async (t) => {
  const w = await world(t);
  const tk = w.sd.createTicket({ summary: 'Figma', requester: MAYA });
  await approve(w, (await propose(w, tk.id)).change);
  const f = path.join(w.d, 'app-register.json'), r = JSON.parse(fs.readFileSync(f)); r.apps.figma.owner = ZARA; fs.writeFileSync(f, JSON.stringify(r));
  await assert.rejects(w.call('sso_stage_app', { ticket_id: tk.id, app_name: 'Figma', ...SAML }), /isn't for this \(owner is different\)/);
});

test('owner: their own request goes to their manager; a leaver stops new access until senior IT approves a new owner', async (t) => {
  const w = await world(t); await live(w);
  const own = w.sd.createTicket({ summary: 'Figma', requester: AMIR });
  assert.equal((await w.call('access_request_approval', { ticket_id: own.id, requester: AMIR, access: 'Figma' })).approver, w.hr.getPerson(AMIR).manager_email);
  setHr(w.d, AMIR, { status: 'leaving' });
  const tk = w.sd.createTicket({ summary: 'Figma', requester: 'ben.carter@contoso.com' });
  const ask = () => w.call('access_request_approval', { ticket_id: tk.id, requester: 'ben.carter@contoso.com', access: 'Figma' });
  await assert.rejects(ask(), /app_request_owner_change/);
  const c = await w.call('app_request_owner_change', { ticket_id: tk.id, app_name: 'Figma', new_owner: ZARA, reason: 'Amir is leaving' });
  await assert.rejects(w.call('app_apply_owner_change', { app_name: 'Figma' }), /hasn't approved/);
  await approve(w, c.change);
  assert.equal((await w.call('app_apply_owner_change', { app_name: 'Figma' })).owner, ZARA);
  assert.equal((await ask()).approver, ZARA);
});

test('an agent cannot write a comment as a person', async (t) => {
  const w = await world(t), desk = await w.desk();
  const tk = w.sd.createTicket({ summary: 'VPN', requester: MAYA });
  for (const author of [`user:${AMIR}`, AMIR, ' USER:amir']) await assert.rejects(desk('servicedesk_add_comment', { id: tk.id, body: 'approve', author }), /agent name/);
  await assert.rejects(desk('servicedesk_change_request', { summary: 'x approve', change: 'x', reason: 'x', systems: 'x', risk: 'low', rollback: 'x', related_ticket: tk.id, requested_by: `user:${AMIR}` }), /agent name/);
  await desk('servicedesk_add_comment', { id: tk.id, body: 'On it', author: 'help-desk-access-manager' });
  assert.equal(w.sd.getTicket(tk.id).comments.length, 1);
});

test('live Entra: the group is created and assigned and the owner is set; placeholders are refused', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-gov-'));
  fs.mkdirSync(path.join(d, 'hr')); fs.copyFileSync(path.join(root, 'data-examples/hr/people.json'), path.join(d, 'hr/people.json'));
  const env = { VIT_NAME_PREFIX: 'acme', M365_MODE: 'live', AZURE_TENANT_ID: 't', AZURE_CLIENT_ID: 'c', AZURE_CLIENT_SECRET: 's', VIT_ALLOW_SSO_SETUP: 'true' };
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') }), hr = createHr({ env, dataDir: d });
  const calls = [];
  const fetchImpl = async (url, o) => {
    const p = url.replace('https://graph.microsoft.com/v1.0', ''), body = o.body && !(o.body instanceof URLSearchParams) ? JSON.parse(o.body) : null; calls.push([o.method, p, body]);
    const j = url.includes('/oauth2/') ? { access_token: 'x', expires_in: 3600 } : p.includes('/instantiate') ? { application: { id: 'app', appId: 'cid' }, servicePrincipal: { id: 'sp' } } : o.method === 'POST' && p === '/groups' ? { id: `g-${body.displayName}` } : p.startsWith('/groups?') ? { value: [] } : { id: 'u1', appId: 'cid' };
    return { ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) };
  };
  const apps = createApps({ env, dataDir: d, configDir, sd, hr }), sso = createSso({ env, dataDir: d, configDir, sd, apps, fetchImpl });
  const tk = sd.createTicket({ summary: 'Figma', requester: MAYA });
  const p = await apps.propose({ ticket_id: tk.id, app_name: 'Figma', owner: AMIR, description: 'Design', reason: 'UI' }); await decideChange(sd, p.change, { by: 'Senior IT' });
  await assert.rejects(sso.stage({ ticket_id: tk.id, app_name: 'Figma', ...SAML }), /placeholder/);
  assert.equal(calls.length, 0);
  const s = await sso.stage({ ticket_id: tk.id, app_name: 'Figma', protocol: 'saml', saml: { acs_url: 'https://www.figma.com/saml/123/consume', entity_id: 'https://www.figma.com/saml/123' } });
  sd.addComment(s.ticket, { body: 'test passed', author: `user:${AMIR}` });
  await decideChange(sd, (await sso.requestRelease({ app: 'Figma' })).change, { by: 'Senior IT' });
  await sso.release({ app: 'Figma' });
  assert.ok(calls.some(([m, u, b]) => m === 'POST' && u === '/groups' && b.displayName === 'acme-app-figma-users'));
  assert.ok(calls.some(([, u, b]) => u === '/servicePrincipals/sp/appRoleAssignedTo' && b.principalId === 'g-acme-app-figma-users'));
  assert.ok(calls.some(([m, u, b]) => m === 'POST' && u === '/servicePrincipals/sp/owners/$ref' && b['@odata.id'].endsWith('/u1')));
  assert.equal(apps.get('Figma').group.id, 'g-acme-app-figma-users');
});
