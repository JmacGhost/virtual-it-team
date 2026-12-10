import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createJiraBackend } from '../mcp/servicedesk/backends/jira.mjs';
import { createWorkflowEngine } from '../mcp/servicedesk/workflow.mjs';
import { createHr, createFirstbase, createM365 } from '../mcp/integrations/lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configDir = path.join(root, 'config');

function company() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-co-'));
  for (const rel of ['hr/people.json', 'mock/m365.json', 'mock/okta.json', 'mock/firstbase.json']) {
    fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
    fs.copyFileSync(path.join(root, 'data-examples', rel), path.join(d, rel));
  }
  const env = {};
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const hr = createHr({ env, dataDir: d });
  return {
    d, sd, hr,
    wf: createWorkflowEngine(sd, configDir),
    fb: createFirstbase({ env, dataDir: d, configDir }),
    m365: createM365({ env, dataDir: d, configDir, hrLookup: (e) => hr.getPerson(e) }),
  };
}

test('new starter on Monday: onboarding runs to COMPLETE in simulation', async () => {
  const { sd, hr, wf, fb, m365 } = company();
  assert.equal(fb.mode, 'simulated');
  const h = hr.addNewStarter({ name: 'Sam Patel', department: 'Sales', start_date: '2026-12-07' });
  assert.equal(h.work_email, 'sam.patel@contoso.com');
  assert.ok(hr.listNewHires().some((x) => x.key === h.key));

  let r = await wf.start({ person: { key: h.key, name: h.name, start_date: h.start_date } });
  assert.equal(r.ticket.summary, 'New starter onboarding: Sam Patel (starts 2026-12-07)');
  assert.equal((await wf.start({ person: { key: h.key, name: h.name } })).already_started, true);
  await assert.rejects(wf.completeStep(r.steps[1].id, { notes: 'x', outputs: {} }), /in order/);
  await assert.rejects(wf.completeStep(r.current_step.id, { notes: 'x', outputs: {} }), /Missing outputs/);

  const done = (outputs) => wf.completeStep(r.current_step.id, { notes: 'ok', outputs });
  const doneKey = (key, outputs) => wf.completeStep(r.current_steps.find((s) => s.key === key).id, { notes: 'ok', outputs });
  r = await done({ hr_id: h.key, work_email: h.work_email, personal_email: h.personal_email, start_date: h.start_date, department: h.department, country: h.country });

  // Firstbase registration and Microsoft 365 groups run side by side
  assert.equal(r.parallel, true);
  assert.deepEqual(r.current_steps.map((s) => s.key).sort(), ['create-firstbase-person', 'm365-groups']);
  const user = await m365.findUser(h.work_email); // provisioned from HR in simulation
  assert.equal(user.displayName, 'Sam Patel');
  const added = await m365.addToRoleGroups(h.work_email, h.department);
  assert.deepEqual(added.map((g) => g.group), ['acme-all-staff', 'acme-dept-sales']);
  r = await doneKey('m365-groups', { m365_groups_added: 'acme-all-staff, acme-dept-sales' });
  const pkg = fb.packageFor({ department: h.department, country: h.country });
  const fbp = await fb.createPerson(h, pkg.packageId);
  r = await doneKey('create-firstbase-person', { firstbase_person_id: fbp.id, firstbase_package: pkg.packageName });
  const m1 = await m365.sendTemplateEmail({ template: 'device-choice', to: h.personal_email, vars: { first_name: 'Sam', start_date: h.start_date, portal_url: fb.portalUrl } });
  r = await done({ device_choice_email_sent_at: m1.sent_at });

  // simulation: first check -> starter has picked a device; second -> shipped
  const [ordered] = await fb.getOrders(fbp.id);
  assert.equal(ordered.status, 'ORDERED');
  r = await done({ firstbase_order_id: ordered.id, device_summary: ordered.items.map((i) => i.title).join(' + ') });
  const [shipped] = await fb.getOrders(fbp.id);
  assert.equal(shipped.shipped, true);
  assert.ok(shipped.tracking[0].trackingUrl);
  r = await done({ tracking_url: shipped.tracking[0].trackingUrl, expected_by: shipped.expectedBy, shipped_email_sent_at: 'now' });

  hr.markStarted(h.key);
  r = await done({ welcome_email_sent_at: 'now' });

  assert.equal(r.complete, true);
  assert.equal(r.progress, '7/7');
  assert.equal(r.ticket.status, 'closed');
  assert.match(r.ticket.summary, /^COMPLETE - New starter onboarding: Sam Patel/);
  assert.equal(hr.getPerson(h.key).status, 'active');
  assert.equal(hr.listNewHires().some((x) => x.key === h.key), false);
  assert.match((await sd.getTicket(r.ticket.id)).comments.at(-1).body, /Onboarding COMPLETE/);
});

test('leaver: lock + device return run in parallel, then offboarding COMPLETE', async () => {
  const { sd, hr, wf, fb, m365 } = company();
  const p = hr.markLeaving('Jordan Blake', { last_day: '2026-12-04' });
  assert.equal(hr.listLeavers().length, 1);
  const everyone = hr.listPeople();
  assert.ok(everyone.some((x) => x.key === p.key && x.status === 'leaving'));
  assert.ok(everyone.every((x) => !('personal_email' in x) && !('address' in x)));
  let r = await wf.start({ workflow: 'offboarding', person: { key: p.key, name: p.name, last_day: p.last_day } });
  assert.equal(r.ticket.summary, 'Leaver offboarding: Jordan Blake (last day 2026-12-04)');
  assert.equal(r.steps.length, 6);
  const done = (id, outputs) => wf.completeStep(id, { notes: 'ok', outputs });

  r = await done(r.current_step.id, { hr_id: p.key, work_email: p.work_email, last_day: p.last_day, department: p.department });

  // Group 2: the lock and the device return are both current at the same time.
  assert.equal(r.parallel, true);
  const lockStep = r.current_steps.find((s) => s.key === 'lock-everything');
  const returnStep = r.current_steps.find((s) => s.key === 'start-device-return');
  assert.ok(lockStep && returnStep);

  // Asset manager starts the Firstbase return and emails the leaver first; the lock can finish in any order.
  const fbp = await fb.findPerson(p.work_email);
  const off = await fb.offboardPerson(fbp.id);
  const mail = await m365.sendTemplateEmail({ template: 'leaver-equipment-return', to: p.personal_email, vars: { first_name: 'Jordan', last_day: p.last_day, items: 'MacBook Air' } });
  assert.match(mail.subject, /Returning your work equipment/);
  r = await done(returnStep.id, { firstbase_person_id: fbp.id, return_status: off.return_status, leaver_email_sent_at: mail.sent_at });
  assert.equal(r.current_steps.length, 1, 'lock step still open');
  assert.equal(r.current_step.key, 'lock-everything');

  const lock = await m365.lockLeaver(p.work_email, p.department);
  assert.equal(lock.account_locked, true);
  assert.equal(lock.sessions_revoked, true);
  assert.deepEqual(lock.groups_removed.map((g) => g.group), ['acme-all-staff', 'acme-dept-sales']);
  assert.deepEqual(lock.devices_locked.map((d) => d.device), ['JBLAKE-MBA', "Jordan's iPhone"]);
  r = await done(lockStep.id, { account_locked_at: lock.locked_at, groups_removed: 'acme-all-staff, acme-dept-sales', devices_locked: '2' });

  // Group 3: Firstbase books a pickup date with the leaver.
  assert.equal(r.current_step.key, 'return-date-booked');
  const [booked] = await fb.getReturns(fbp.id);
  assert.equal(booked.status, 'PICKUP_SCHEDULED');
  assert.match(booked.pickup_date, /^\d{4}-\d{2}-\d{2}$/);
  r = await done(r.current_step.id, { return_pickup_date: booked.pickup_date });

  // Group 4: wait until the courier delivers it back.
  let ret;
  for (let i = 0; i < 5; i++) {
    [ret] = await fb.getReturns(fbp.id);
    if (ret.returned) break;
    r = await wf.waitStep(r.current_step.id, { reason: `return ${ret.status}` });
  }
  assert.equal(ret.returned, true);
  r = await done(r.current_step.id, { return_status: ret.status });
  hr.markLeft(p.key);
  r = await done(r.current_step.id, { manager_email_sent_at: 'now' });

  assert.equal(r.complete, true);
  assert.match(r.ticket.summary, /^COMPLETE - Leaver offboarding: Jordan Blake/);
  assert.equal(hr.getPerson(p.key).status, 'left');
  assert.match((await sd.getTicket(r.ticket.id)).comments.at(-1).body, /Offboarding COMPLETE/);
  const user = await m365.findUser(p.work_email);
  assert.deepEqual(user.groups, []);
  assert.equal(user.accountEnabled, false);
  assert.ok(user.devices.every((d) => d.locked));
});

test('blocked step flags the workflow for a human', async () => {
  const { sd, wf } = company();
  let r = await wf.start({ person: { key: 'X', name: 'Pat Doe' } });
  r = await wf.blockStep(r.current_step.id, { reason: 'HR record has no address' });
  assert.equal(r.ticket.status, 'escalated');
  assert.equal((await sd.getTicket(r.steps[0].id)).approval_needed, true);
});

test('guardrails: unknown people, unmapped groups, live account disable', async () => {
  const { hr, m365, d } = company();
  assert.throws(() => hr.markLeaving('Nobody Here', { last_day: '2026-12-01' }), /No one matching/);
  await assert.rejects(m365.addToRoleGroups('nobody@contoso.com', 'Sales'), /doesn't exist/);
  const r = await m365.addToRoleGroups('jordan.blake@contoso.com', 'Unknown Dept');
  assert.deepEqual(r.map((g) => g.group), ['acme-all-staff']);
  const fake = async (url) => ({ ok: true, status: 200, json: async () => ({ access_token: 't', expires_in: 3600 }), text: async () => JSON.stringify(url.includes('/users/') ? { id: 'u1', mail: 'x@contoso.com' } : {}) });
  const live = createM365({ env: { M365_MODE: 'live', AZURE_TENANT_ID: 't', AZURE_CLIENT_ID: 'c', AZURE_CLIENT_SECRET: 's' }, dataDir: d, configDir, fetchImpl: fake });
  await assert.rejects(live.disableAccount('x@contoso.com'), /needs a human/);
});

test('jira backend creates subtasks under the parent and stores our fields', async () => {
  const calls = [];
  const props = {};
  let n = 0;
  const fake = async (url, init) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push([init.method, u.pathname, body]);
    const json = (o, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(o) });
    if (init.method === 'POST' && u.pathname === '/rest/api/3/issue') return json({ key: `IT-${++n}` }, 201);
    const prop = u.pathname.match(/issue\/(IT-\d+)\/properties\/vit/);
    if (prop && init.method === 'PUT') { props[prop[1]] = body; return { ok: true, status: 204, text: async () => '' }; }
    if (prop) return json({ value: props[prop[1]] });
    if (u.pathname.endsWith('/comment')) return json({ comments: [] });
    const get = u.pathname.match(/issue\/(IT-\d+)$/);
    if (get) return json({ key: get[1], fields: { summary: 's', status: { name: 'To Do' } } });
    return json({});
  };
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-j-'));
  const sd = createJiraBackend({ JIRA_BASE_URL: 'https://x.atlassian.net', JIRA_EMAIL: 'a', JIRA_API_TOKEN: 'b', JIRA_PROJECT_KEY: 'IT' }, { dataDir: d, kbDir: d, fetchImpl: fake });
  const p = await sd.createTicket({ summary: 'Onboarding', requester: 'hr', type: 'onboarding' });
  const s = await sd.createTicket({ summary: '[1/7] Verify', requester: 'hr', type: 'subtask', parent: p.id, step: 1 });
  const subCreate = calls.filter((c) => c[1] === '/rest/api/3/issue')[1][2];
  assert.equal(subCreate.fields.issuetype.name, 'Subtask');
  assert.deepEqual(subCreate.fields.parent, { key: 'IT-1' });
  assert.equal(s.step, 1);
  assert.equal(p.type, 'onboarding');
  assert.equal(p.url, 'https://x.atlassian.net/browse/IT-1');
});
