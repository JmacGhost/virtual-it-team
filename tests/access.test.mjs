import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createHr, createIdentity } from '../mcp/integrations/lib.mjs';
import { createAccess, decide } from '../mcp/integrations/access.mjs';
import { createGateway } from '../chat/gateway.mjs';
import { findTicketWork } from '../mcp/servicedesk/conversation.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configDir = path.join(root, 'config');
function setup() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-acc-'));
  for (const rel of ['hr/people.json', 'mock/m365.json']) {
    fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
    fs.copyFileSync(path.join(root, 'data-examples', rel), path.join(d, rel));
  }
  const env = {};
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const hr = createHr({ env, dataDir: d });
  const idp = createIdentity({ env, dataDir: d, configDir, hrLookup: (e) => hr.getPerson(e) });
  return { d, sd, hr, idp, access: createAccess({ configDir, sd, idp, hr }), gw: createGateway({ env, sd, dataDir: d, fetchImpl: async () => ({ ok: true }) }) };
}

test('approval words', () => {
  assert.equal(decide('Approved, thanks'), 'approved');
  assert.equal(decide('yes go ahead'), 'approved');
  assert.equal(decide('No, reject this'), 'rejected');
  assert.equal(decide('not approved'), 'rejected');
  assert.equal(decide('what is this for?'), null);
});

test('access request: manager approves in chat, then it is granted', async () => {
  const { sd, idp, access, gw } = setup();
  const a = await gw.handleInbound({ from: 'jordan.blake@contoso.com', text: 'Can I get access to Salesforce please?' });
  const id = a.ticket.id;
  await assert.rejects(access.requestApproval({ ticket_id: id, requester: 'jordan.blake@contoso.com', access: 'Jira Admin' }), /isn't on the requestable list/);
  const r = await access.requestApproval({ ticket_id: id, requester: 'jordan.blake@contoso.com', access: 'salesforce' });
  assert.equal(r.approver, 'manager.sales@contoso.com');
  await assert.rejects(access.grant({ ticket_id: id }), /Not approved \(status: pending\)/);

  // the requester can't approve their own request
  await gw.handleInbound({ from: 'jordan.blake@contoso.com', text: 'approved' });
  await assert.rejects(access.grant({ ticket_id: id }), /Not approved/);

  // the gateway asks the approver, who answers in chat
  await gw.deliverReplies();
  assert.ok(sd.getTicket(id).meta.approval.notified_at);
  const reply = await gw.handleInbound({ from: 'manager.sales@contoso.com', text: 'Approve' });
  assert.equal(reply.ticket.id, id);
  const work = await findTicketWork(sd, { tickets: [id], replies: {} });
  sd.updateTicket(id, { assignee: 'help-desk-access-manager' });
  assert.equal((await findTicketWork(sd, { tickets: [id], replies: {} }))[0].agent, 'help-desk-access-manager');
  assert.ok(work.length >= 1);

  const g = await access.grant({ ticket_id: id });
  assert.equal(g.status, 'granted');
  assert.equal(g.approved_by, 'manager.sales@contoso.com');
  assert.ok((await idp.findUser('jordan.blake@contoso.com')).groups.includes('Salesforce'));
  assert.equal((await access.grant({ ticket_id: id })).already_granted, true);
});

test('access request: rejection is recorded and nothing is granted', async () => {
  const { sd, idp, access, gw } = setup();
  const t = sd.createTicket({ summary: 'VPN please', requester: 'jordan.blake@contoso.com' });
  await access.requestApproval({ ticket_id: t.id, requester: 'jordan.blake@contoso.com', access: 'VPN' });
  await gw.handleInbound({ from: 'manager.sales@contoso.com', text: 'No, not needed for this role', ticket_id: t.id });
  await assert.rejects(access.grant({ ticket_id: t.id }), /status: rejected/);
  assert.equal((await access.reject({ ticket_id: t.id })).status, 'rejected');
  assert.ok(!(await idp.findUser('jordan.blake@contoso.com')).groups.includes('VPN'));
});

// ---- SSO app setup ----
import { createSso } from '../mcp/integrations/sso.mjs';

test('SSO: test first, then senior IT approves the release; names follow the rules', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-sso-'));
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const sso = createSso({ env: { VIT_COMPANY_DOMAIN: 'contoso.com', VIT_NAME_PREFIX: 'acme' }, dataDir: d, configDir: path.join(root, 'config'), sd });
  const t = sd.createTicket({ summary: 'Set up SSO for Notion', description: 'Admin guide: https://example.com/notion-saml', requester: 'it.admin@contoso.com' });
  await assert.rejects(sso.stage({ ticket_id: t.id, app_name: 'Notion', protocol: 'saml', saml: { acs_url: 'https://x' } }), /entity_id/);
  await assert.rejects(sso.stage({ ticket_id: t.id, app_name: 'Notion', protocol: 'saml', saml: { acs_url: 'a', entity_id: 'b' }, release_groups: ['Notion Users'] }), /acme-app-notion-users/);
  const r = await sso.stage({ ticket_id: t.id, app_name: 'Notion', protocol: 'saml', saml: { acs_url: 'https://www.notion.so/sso/saml', entity_id: 'https://www.notion.so/sso/saml/abc', attributes: [{ name: 'email', value: 'user.email' }] } });
  assert.equal(r.status, 'staged');
  assert.equal(r.test_app, 'acme-notion-test'); assert.equal(r.prod_app, 'acme-notion');
  assert.equal(r.test_user.login, 'acme-notion-test@contoso.com');
  assert.equal(r.test_group.name, 'acme-app-notion-test-users');
  assert.deepEqual(r.release_groups, ['acme-app-notion-users']);
  const subs = sd.listSubtasks(r.project);
  assert.equal(subs.length, 8);
  assert.equal(subs[5].assignee, 'senior-it');
  assert.ok(subs.every((s) => /Checked and passed when:/.test(s.description)));
  assert.ok(!JSON.stringify(sd.getTicket(r.project)).includes('Simulated-Temp') && !JSON.stringify(subs).includes('Simulated-Temp'), 'no secrets in tickets');
  assert.ok(fs.existsSync(path.join(d, 'secrets', 'sso-notion.json')));
  assert.equal((await sso.stage({ ticket_id: t.id, app_name: 'Notion', protocol: 'saml', saml: { acs_url: 'a', entity_id: 'b' } })).already_staged, true);

  // 1. nothing goes further until the test passes
  await assert.rejects(sso.release({ app: 'Notion' }), /test acme-notion-test/);
  sd.addComment(t.id, { body: 'test passed', author: 'user:someone.else@contoso.com' });
  assert.equal((await sso.releaseStatus({ app: 'Notion' })).status, 'test_pending', 'only the requester can pass the test');
  sd.addComment(t.id, { body: 'Signed in with the test user, test passed', author: 'user:it.admin@contoso.com' });
  let st = await sso.releaseStatus({ app: 'Notion' });
  assert.equal(st.status, 'change_not_raised'); assert.match(st.next, /servicedesk_change_request/);
  await assert.rejects(sso.release({ app: 'Notion' }), /senior IT/);

  // 2. senior IT decides the release change
  const cr = sd.createTicket({ summary: 'Change request: release acme-notion', requester: 'it', type: 'change', assignee: 'senior-it' });
  sd.updateTicket(cr.id, { approval_needed: true, meta: { itil: 'change', change: { related_ticket: t.id, requested_by: 'help-desk-access-manager' } } });
  assert.equal((await sso.releaseStatus({ app: 'Notion' })).status, 'change_waiting');
  await assert.rejects(sso.release({ app: 'Notion' }), /Waiting for senior IT/);
  sd.updateTicket(cr.id, { approval_needed: false, meta: { change: { related_ticket: t.id, decision: 'approved', decided_by: 'Alex Morgan' } } });
  assert.equal((await sso.releaseStatus({ app: 'Notion' })).status, 'approved');
  await assert.rejects(sso.release({ app: 'Notion', groups: ['Everyone at Notion'] }), /naming rules/);
  const rel = await sso.release({ app: 'Notion' });
  assert.equal(rel.app, 'acme-notion');
  assert.deepEqual(rel.groups, ['acme-app-notion-users']);
  assert.equal(rel.approved_by, 'Alex Morgan'); assert.equal(rel.change, cr.id);
  assert.equal(rel.test_user_disabled, 'acme-notion-test@contoso.com');
  assert.equal((await sso.release({ app: 'Notion' })).already_released, true);
});

test('SSO: live Okta creates a hidden SAML app, test group and test user; needs the allow flag', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-sso-'));
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const env = { VIT_IDENTITY_PROVIDER: 'okta', OKTA_MODE: 'live', OKTA_ORG_URL: 'https://acme.okta.com', OKTA_API_TOKEN: 't', VIT_COMPANY_DOMAIN: 'acme.com' };
  const calls = [];
  const fetchImpl = async (url, o) => {
    calls.push([o.method, url.replace('https://acme.okta.com/api/v1', ''), o.body ? JSON.parse(o.body) : null]);
    const res = (j) => ({ ok: true, status: 200, text: async () => JSON.stringify(j) });
    if (o.method === 'POST' && url.endsWith('/apps')) return res({ id: 'app1', name: 'acme_notion_1' });
    if (o.method === 'POST' && url.endsWith('/groups')) return res({ id: 'g1' });
    if (o.method === 'POST' && url.includes('/users?activate=true')) return res({ id: 'u1' });
    return { ok: true, status: 204, text: async () => '' };
  };
  const t = sd.createTicket({ summary: 'SSO for Notion', requester: 'it.admin@acme.com' });
  const off = createSso({ env, dataDir: d, configDir: path.join(root, 'config'), sd, fetchImpl });
  await assert.rejects(off.stage({ ticket_id: t.id, app_name: 'Notion', protocol: 'saml', saml: { acs_url: 'https://n/acs', entity_id: 'https://n/e' } }), /VIT_ALLOW_SSO_SETUP/);
  assert.equal(calls.length, 0);
  const sso = createSso({ env: { ...env, VIT_ALLOW_SSO_SETUP: 'true' }, dataDir: d, configDir: path.join(root, 'config'), sd, fetchImpl });
  const r = await sso.stage({ ticket_id: t.id, app_name: 'Notion', protocol: 'saml', saml: { acs_url: 'https://n/acs', entity_id: 'https://n/e' } });
  const app = calls.find(([m, p]) => m === 'POST' && p === '/apps')[2];
  assert.equal(app.signOnMode, 'SAML_2_0');
  assert.equal(app.label, 'acme-notion-test', 'the test copy is named <co>-<app>-test');
  assert.equal(app.visibility.hide.web, true);
  assert.equal(app.settings.signOn.audience, 'https://n/e');
  assert.ok(calls.some(([m, p]) => m === 'PUT' && p === '/apps/app1/groups/g1'), 'only the test group is assigned');
  assert.equal(calls.filter(([m, p]) => m === 'PUT' && p.startsWith('/apps/')).length, 1);
  const user = calls.find(([, p]) => p.startsWith('/users'))[2];
  assert.deepEqual([user.profile.login, user.profile.email], ['acme-notion-test@acme.com', 'it.admin@acme.com']);
  assert.equal(r.values.idp_metadata_url, 'https://acme.okta.com/app/app1/sso/saml/metadata');
});

test('chat: test as someone by first name or full name instead of an email', async () => {
  const { sd, gw } = setup();
  const r = await gw.handleInbound({ from: 'Maya', text: 'My laptop is slow', source: 'chat-page' });
  assert.equal(r.ticket.requester, 'maya.patel@contoso.com');
  const r2 = await gw.handleInbound({ from: 'grace price', text: 'new: VPN keeps dropping', source: 'chat-page' });
  assert.equal(r2.ticket.requester, 'grace.price@contoso.com');
  await assert.rejects(gw.handleInbound({ from: 'Nobody', text: 'hi' }), /Nobody called "Nobody"/);
  assert.equal((await gw.handleInbound({ from: 'jordan.blake@contoso.com', text: 'hello' })).ticket.requester, 'jordan.blake@contoso.com');
  assert.ok(sd.getTicket(r.ticket.id));
});
