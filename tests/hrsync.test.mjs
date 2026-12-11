import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createApps } from '../mcp/integrations/apps.mjs';
import { createHr } from '../mcp/integrations/lib.mjs';
import { createBambooHr, countryCode, bambooSubdomain } from '../mcp/integrations/bamboohr.mjs';
import { createHrSync } from '../mcp/microsoft/hrsync.mjs';
import { decideChange } from '../mcp/servicedesk/change-decision.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configDir = path.join(root, 'config');
const plus = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const res = (status, j) => ({ ok: status < 300, status, json: async () => j, text: async () => (j ? JSON.stringify(j) : '') });

// a tiny BambooHR: one custom report with everyone
function fakeBamboo(employees) {
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push({ url, ...o }); return o.headers.authorization === `Basic ${Buffer.from('bhr-key:x').toString('base64')}` ? res(200, { employees }) : res(401, {}); };
  return { calls, fetchImpl };
}
const PEOPLE = [
  { id: '7', firstName: 'Ava', lastName: 'Stone', displayName: 'Ava Stone', workEmail: '', department: 'Finance', jobTitle: 'Analyst', supervisorEmail: 'boss@acme.onmicrosoft.com', hireDate: plus(3), terminationDate: '0000-00-00', status: 'Active', country: 'United Kingdom', homeEmail: 'ava@home.example' },
  { id: '8', firstName: 'Ben', lastName: 'Ray', workEmail: 'ben.ray@acme.onmicrosoft.com', department: 'Sales', hireDate: '2020-01-01', terminationDate: plus(10), status: 'Active', country: 'United States' },
  { id: '9', firstName: 'Cal', lastName: 'Ode', workEmail: 'cal@efficientoffice.com', department: 'IT', hireDate: '2019-01-01', terminationDate: '2024-01-01', status: 'Inactive', country: 'Canada' },
  { id: '10', firstName: 'Dee', lastName: 'Fox', workEmail: '', department: '', hireDate: plus(1), status: 'Active', country: '' },
];
const ENV = { HR_PROVIDER: 'bamboohr', BAMBOOHR_SUBDOMAIN: 'https://vit.bamboohr.com/home', BAMBOOHR_API_KEY: 'bhr-key', HRSYNC_UPN_DOMAIN: 'acme.onmicrosoft.com' };

test('BambooHR: read-only source of truth, status from its dates, sign-in names in the company domain', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-bhr-')), { calls, fetchImpl } = fakeBamboo(PEOPLE);
  assert.equal(bambooSubdomain('https://vit.bamboohr.com/settings'), 'vit');
  assert.equal(countryCode('United Kingdom'), 'GB'); assert.equal(countryCode('UK'), 'GB'); assert.equal(countryCode('gb'), 'GB'); assert.equal(countryCode('ZZ'), null); assert.equal(countryCode('Germany'), 'DE'); assert.equal(countryCode('Russia'), 'RU'); assert.equal(countryCode('Serbia'), 'RS'); assert.equal(countryCode('Narnia'), null);
  const hr = createHr({ env: ENV, dataDir: d, fetchImpl });
  assert.equal(hr.provider, 'bamboohr');
  assert.throws(() => hr.listPeople(), /hasn't been read yet/);
  assert.deepEqual(await hr.refresh(), { refreshed: true, people: 4 });
  assert.equal(calls[0].url, 'https://vit.bamboohr.com/api/v1/reports/custom?format=JSON&onlyCurrent=false');
  assert.equal((await hr.refresh()).refreshed, false, 'once a minute at most');
  assert.equal(calls.length, 1);
  const again = createHr({ env: ENV, dataDir: d, fetchImpl });
  assert.equal((await again.refresh()).refreshed, false, 'another process uses the same fresh copy');

  const ava = hr.getPerson('BHR-7');
  assert.equal(ava.status, 'hired'); assert.equal(ava.work_email, 'ava.stone@acme.onmicrosoft.com'); assert.equal(ava.country, 'GB'); assert.equal(ava.personal_email, 'ava@home.example');
  assert.equal(hr.getPerson('ben.ray@acme.onmicrosoft.com').status, 'leaving');
  const cal = hr.getPerson('Cal Ode');
  assert.equal(cal.status, 'left'); assert.equal(cal.work_email, 'cal.ode@acme.onmicrosoft.com', 'a work email outside the company domain is not used for the account'); assert.equal(cal.bamboohr_work_email, 'cal@efficientoffice.com');
  assert.deepEqual(hr.listNewHires().map((p) => p.key), ['BHR-7', 'BHR-10']);
  assert.deepEqual(hr.listLeavers().map((p) => p.key), ['BHR-8']);
  assert.ok(!('personal_email' in hr.listPeople()[0]), 'the IdP list has no personal email');
  assert.throws(() => hr.addNewStarter({ name: 'X' }), /done by HR in BambooHR \(https:\/\/vit\.bamboohr\.com\)/);
  assert.throws(() => hr.markLeaving('BHR-7', {}), /BambooHR/);
  assert.match(hr.markStarted('BHR-7').note, /nothing was changed/);

  const bad = createBambooHr({ env: { ...ENV, BAMBOOHR_API_KEY: 'wrong' }, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'vit-bhr-')), fetchImpl });
  await assert.rejects(bad.refresh(), /refused the API key/);
  assert.throws(() => createHr({ env: { HR_PROVIDER: 'bamboohr' }, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'vit-bhr-')) }).listPeople(), /add BAMBOOHR_SUBDOMAIN and BAMBOOHR_API_KEY in Settings > Keys/);
  assert.equal(createHr({ env: {}, dataDir: d }).mode, 'virtual', 'the virtual HR stays the default');
});

// a tiny Entra for the HR sync app
function fakeEntra() {
  const db = { users: [{ id: 'm1', displayName: 'Boss', userPrincipalName: 'boss@acme.onmicrosoft.com', employeeId: null }], writes: [], roles: ['User.ReadWrite.All'] };
  const fetchImpl = async (url, o) => {
    if (url.includes('/oauth2/')) { assert.match(String(o.body), /client_id=hrsync-app/); return res(200, { access_token: `h.${Buffer.from(JSON.stringify({ roles: db.roles })).toString('base64url')}.s`, expires_in: 3600 }); }
    const p = decodeURIComponent(url.replace('https://graph.microsoft.com/v1.0', '')), b = o.body ? JSON.parse(o.body) : null; let m;
    if (o.method !== 'GET') db.writes.push([o.method, p, b]);
    if (o.method === 'POST' && p === '/users') { const u = { id: `u${db.users.length + 1}`, ...b }; db.users.push(u); return res(201, u); }
    if (o.method === 'PUT' && p.endsWith('/manager/$ref')) return res(204);
    if ((m = p.match(/^\/users\?\$filter=employeeId eq '([^']*)'/))) return res(200, { value: db.users.filter((u) => u.employeeId === m[1]) });
    if (p.startsWith('/users?')) return res(200, { value: db.users });
    if ((m = p.match(/^\/users\/([^?]+)\?/))) { const u = db.users.find((x) => x.userPrincipalName === m[1]); return u ? res(200, u) : res(404, { error: { message: 'no' } }); }
    return res(500, { error: { message: `unexpected ${o.method} ${p}` } });
  };
  return { db, fetchImpl };
}

async function setup(extra = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-hrsync-'));
  const env = { ...ENV, HRSYNC_MODE: 'live', MS_TENANT_ID: 't', HRSYNC_CLIENT_ID: 'hrsync-app', HRSYNC_CLIENT_SECRET: 'top-secret', ...extra };
  const hr = createHr({ env, dataDir: d, fetchImpl: fakeBamboo(PEOPLE).fetchImpl }); await hr.refresh();
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') }), { db, fetchImpl } = fakeEntra();
  const { raiseChange, finish } = createApps({ env, dataDir: d, configDir, sd, hr });
  const t = sd.createTicket({ summary: 'New starters from BambooHR', requester: 'it@acme.onmicrosoft.com' });
  return { sd, db, t, s: createHrSync({ env, configDir, hr, sd, raiseChange, finish, fetchImpl }) };
}

test('HR sync: an Entra account is created from HR only after senior IT approved it, once, exactly as approved', async () => {
  const { sd, db, t, s } = await setup();
  assert.deepEqual((await s.status()).missing_permissions, []);
  const before = await s.check();
  assert.deepEqual(before.missing_accounts.map((p) => p.key), ['BHR-7', 'BHR-10'], 'starters within the lead time and active people; nobody leaving or left');

  await assert.rejects(s.request({ ticket_id: t.id, person: 'BHR-10', reason: 'x' }), /missing department, country in HR/);
  await assert.rejects(s.request({ ticket_id: t.id, person: 'BHR-9', reason: 'x' }), /"left" in HR/);
  const r = await s.request({ ticket_id: t.id, person: 'BHR-7', reason: 'Starts on ' + plus(3) });
  const desc = sd.getTicket(r.change).description;
  assert.match(desc, /THIS IS REAL[\s\S]*ava\.stone@acme\.onmicrosoft\.com[\s\S]*Finance[\s\S]*boss@acme\.onmicrosoft\.com[\s\S]*Raised by: people-tech/);
  assert.equal((await s.request({ ticket_id: t.id, person: 'BHR-7', reason: 'again' })).change, r.change, 'one change per person');
  await assert.rejects(s.apply({ change_id: r.change }), /hasn't decided/);
  assert.equal(db.writes.length, 0, 'nothing is written to Microsoft before the approval');

  await decideChange(sd, r.change, { by: 'Senior IT (jermaine)' });
  const done = await s.apply({ change_id: r.change });
  assert.equal(done.result, 'created'); assert.equal(done.manager, 'boss@acme.onmicrosoft.com');
  const [, , body] = db.writes[0];
  assert.equal(body.employeeId, 'BHR-7'); assert.equal(body.usageLocation, 'GB'); assert.equal(body.department, 'Finance'); assert.equal(body.passwordProfile.forceChangePasswordNextSignIn, true);
  assert.equal(body.employeeHireDate, `${plus(3)}T00:00:00Z`);
  assert.ok(!JSON.stringify(sd.getTicket(r.change)).includes(body.passwordProfile.password), 'the first password is never written down');
  assert.equal((await s.apply({ change_id: r.change })).already_done, true);
  assert.equal(db.writes.filter((w) => w[1] === '/users').length, 1);
  assert.equal(sd.getTicket(r.change).status, 'resolved');
  assert.match(sd.getTicket(t.id).comments.map((c) => c.body).join('\n'), /ava\.stone@acme\.onmicrosoft\.com created[\s\S]*Approved by Senior IT/);
  await assert.rejects(s.request({ ticket_id: t.id, person: 'BHR-7', reason: 'x' }), /already has an Entra account/);
  assert.deepEqual((await s.check()).missing_accounts.map((p) => p.key), ['BHR-10']);
  await assert.rejects(s.request({ ticket_id: t.id, person: 'BHR-8', reason: 'x' }), /"leaving" in HR/);
});

test('HR sync: rejected or unrelated changes create nothing; off until switched on with its own keys', async () => {
  const { sd, db, t, s } = await setup();
  const r = await s.request({ ticket_id: t.id, person: 'BHR-7', reason: 'x' });
  await decideChange(sd, r.change, { by: 'Senior IT', reject: 'Not yet' });
  await assert.rejects(s.apply({ change_id: r.change }), /Not yet/);
  const other = sd.createTicket({ summary: 'Change request: other', requester: 'it', type: 'change' }); await decideChange(sd, other.id, { by: 'Senior IT' });
  await assert.rejects(s.apply({ change_id: other.id }), /isn't an HR sync change/);
  assert.equal(db.writes.length, 0);
  const off = (await setup({ HRSYNC_MODE: '' })).s;
  assert.equal(off.configured, false);
  await assert.rejects(off.check(), /HRSYNC_MODE=live/);
  const noKey = (await setup({ HRSYNC_CLIENT_SECRET: '' })).s;
  assert.deepEqual((await noKey.status()).missing_keys, ['HRSYNC_CLIENT_SECRET']);
});
