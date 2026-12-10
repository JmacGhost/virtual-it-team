import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createHr, createIdentity, identityProvider } from '../mcp/integrations/lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configDir = path.join(root, 'config');
function company() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-okta-'));
  for (const rel of ['hr/people.json', 'mock/okta.json']) {
    fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
    fs.copyFileSync(path.join(root, 'data-examples', rel), path.join(d, rel));
  }
  return d;
}

test('provider choice: microsoft by default, okta when asked', () => {
  assert.equal(identityProvider({}), 'microsoft');
  assert.equal(identityProvider({ VIT_IDENTITY_PROVIDER: 'Okta' }), 'okta');
  const d = company();
  assert.equal(createIdentity({ env: {}, dataDir: d, configDir }).provider, 'microsoft');
  assert.equal(createIdentity({ env: { VIT_IDENTITY_PROVIDER: 'okta' }, dataDir: d, configDir }).provider, 'okta');
});

test('okta + microsoft 365: Okta for accounts, Outlook for email', async () => {
  const d = company();
  const env = { VIT_IDENTITY_PROVIDER: 'okta-microsoft' };
  const hr = createHr({ env, dataDir: d });
  const idp = createIdentity({ env, dataDir: d, configDir, hrLookup: (e) => hr.getPerson(e) });
  assert.equal(identityProvider(env), 'okta');
  assert.deepEqual([idp.provider, idp.email, idp.mode], ['okta', 'microsoft', 'okta simulated, microsoft 365 simulated']);
  const lock = await idp.lockLeaver('jordan.blake@contoso.com', 'Sales');
  assert.equal(lock.account_locked, true);
  assert.equal(lock.google_signed_out, undefined);
  assert.match(lock.microsoft_365, /Entra/);
  const m = await idp.sendTemplateEmail({ template: 'device-choice', to: 'sam@example.com', vars: { first_name: 'Sam', start_date: '2026-12-07', portal_url: 'x' } });
  assert.doesNotMatch(fs.readFileSync(path.resolve(m.saved_to), 'utf8'), /Gmail/, 'sent from Outlook, not Gmail');
});

test('okta + google in simulation: joiner groups, leaver locked, email to outbox', async () => {
  const d = company();
  const env = { VIT_IDENTITY_PROVIDER: 'okta' };
  const hr = createHr({ env, dataDir: d });
  const idp = createIdentity({ env, dataDir: d, configDir, hrLookup: (e) => hr.getPerson(e) });
  assert.equal(idp.mode, 'okta simulated, google simulated');
  const h = hr.addNewStarter({ name: 'Sam Patel', department: 'Sales', start_date: '2026-12-07' });
  assert.equal((await idp.findUser(h.work_email)).displayName, 'Sam Patel');
  assert.deepEqual((await idp.addToRoleGroups(h.work_email, 'Sales')).map((g) => g.group), ['acme-all-staff', 'acme-dept-sales']);
  const lock = await idp.lockLeaver('jordan.blake@contoso.com', 'Sales');
  assert.equal(lock.account_locked, true);
  assert.equal(lock.devices_locked.length, 2);
  const u = JSON.parse(fs.readFileSync(path.join(d, 'mock/okta.json'), 'utf8')).users.find((x) => x.mail === 'jordan.blake@contoso.com');
  assert.equal(u.status, 'SUSPENDED');
  assert.deepEqual(u.groups, []);
  const cwd = process.cwd(); process.chdir(d);
  try {
    const m = await idp.sendTemplateEmail({ template: 'device-choice', to: 'sam@example.com', vars: { first_name: 'Sam', start_date: '2026-12-07', portal_url: 'x' } });
    assert.equal(m.mode, 'simulated');
  } finally { process.chdir(cwd); }
});

test('okta live: locking a real leaver needs a human until allowed', async () => {
  const d = company();
  const fake = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ id: '00u1', status: 'ACTIVE', profile: { email: 'x@contoso.com', login: 'x@contoso.com', firstName: 'X', lastName: 'Y' } }) });
  const idp = createIdentity({ env: { VIT_IDENTITY_PROVIDER: 'okta', OKTA_MODE: 'live', OKTA_ORG_URL: 'https://co.okta.com', OKTA_API_TOKEN: 't' }, dataDir: d, configDir, fetchImpl: fake });
  await assert.rejects(idp.lockLeaver('x@contoso.com', 'Sales'), /needs a human/);
  await assert.rejects(idp.disableAccount('x@contoso.com'), /needs a human/);
});

test('okta + google live: calls the right APIs to lock a leaver and send Gmail', async () => {
  const d = company();
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyFile = path.join(d, 'sa.json');
  fs.writeFileSync(keyFile, JSON.stringify({ client_email: 'vit@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
  const calls = [];
  const fake = async (url, init = {}) => {
    const u = new URL(url); calls.push(`${init.method || 'GET'} ${u.host}${u.pathname}`);
    const json = (o, status = 200) => ({ ok: true, status, json: async () => o, text: async () => JSON.stringify(o) });
    if (u.host === 'oauth2.googleapis.com') return json({ access_token: 'g', expires_in: 3600 });
    if (u.pathname === '/api/v1/users/x%40contoso.com' || u.pathname === '/api/v1/users/x@contoso.com') return json({ id: '00u1', status: 'ACTIVE', profile: { email: 'x@contoso.com', login: 'x@contoso.com', firstName: 'X', lastName: 'Y' } });
    if (u.pathname.endsWith('/devices/mobile')) return json({ mobiledevices: [{ resourceId: 'm1', model: 'Pixel 9' }] });
    return { ok: true, status: 204, text: async () => '' };
  };
  const env = { VIT_IDENTITY_PROVIDER: 'okta', OKTA_MODE: 'live', OKTA_ORG_URL: 'https://co.okta.com', OKTA_API_TOKEN: 't', OKTA_ALLOW_ACCOUNT_LOCK: 'true',
    GOOGLE_MODE: 'live', GOOGLE_SERVICE_ACCOUNT_FILE: keyFile, GOOGLE_ADMIN_EMAIL: 'admin@contoso.com', GOOGLE_SENDER_MAILBOX: 'it@contoso.com' };
  const idp = createIdentity({ env, dataDir: d, configDir, fetchImpl: fake });
  const r = await idp.lockLeaver('x@contoso.com', 'Sales');
  assert.equal(r.google_signed_out, true);
  for (const c of ['POST co.okta.com/api/v1/users/00u1/lifecycle/suspend', 'DELETE co.okta.com/api/v1/users/00u1/sessions',
    'DELETE co.okta.com/api/v1/groups/REPLACE-okta-sales-group-id/users/00u1', 'POST admin.googleapis.com/admin/directory/v1/users/x%40contoso.com/signOut',
    'POST admin.googleapis.com/admin/directory/v1/customer/my_customer/devices/mobile/m1/action']) assert.ok(calls.includes(c), c);
  assert.deepEqual(r.devices_locked.map((x) => x.result), ['blocked', 'lock in your MDM (not connected)']);
  const m = await idp.sendTemplateEmail({ template: 'device-choice', to: 'sam@example.com', vars: { first_name: 'Sam', start_date: '2026-12-07', portal_url: 'x' } });
  assert.equal(m.sent, true);
  assert.ok(calls.includes('POST gmail.googleapis.com/gmail/v1/users/it%40contoso.com/messages/send'));
});
