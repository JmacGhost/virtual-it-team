import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNaming, auditNames } from '../mcp/integrations/naming.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('names follow <co>-<app>, <co>-app-<app>-<role>, <co>-dept-<team>', () => {
  const n = createNaming({ VIT_NAME_PREFIX: 'Acme' });
  assert.equal(n.app('Sales Force'), 'acme-sales-force');
  assert.equal(n.testApp('Salesforce'), 'acme-salesforce-test');
  assert.equal(n.appGroup('Salesforce', 'admins'), 'acme-app-salesforce-admins');
  assert.equal(n.testGroup('Salesforce'), 'acme-app-salesforce-test-users');
  assert.equal(n.deptGroup('Finance'), 'acme-dept-finance');
  assert.throws(() => n.appGroup('x', 'owners'), /users or admins/);
  for (const ok of ['acme-salesforce', 'acme-salesforce-test', 'acme-app-salesforce-users', 'acme-app-salesforce-admins', 'acme-dept-finance', 'acme-all-staff'])
    assert.equal(n.check(ok).ok, true, ok);
  const cases = [['Salesforce', 'app', 'acme-salesforce'], ['acme.salesforce', 'app', 'acme-salesforce'], ['Salesforce Users', 'group', 'acme-app-salesforce-users'],
    ['Salesforce Admins', 'group', 'acme-app-salesforce-admins'], ['Sales Team', 'group', 'acme-dept-sales'], ['All Staff', 'group', 'acme-all-staff'],
    ['SSO-Test-Zoom', 'group', 'acme-app-zoom-test-users'], ['acme-app-salesforce-owners', 'app_group', 'acme-app-salesforce-owners-users']];
  for (const [bad, kind, want] of cases) { const r = n.check(bad, kind); assert.equal(r.ok, false, bad); assert.equal(r.suggestion, want, bad); }
  assert.equal(n.check('acme-app-salesforce-users', 'app').ok, false, 'a group name is not an app name');
  assert.throws(() => createNaming({ VIT_NAME_PREFIX: 'a' }), /short company name/);
});

test('the audit flags names that break the rules, with what they should be', () => {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-names-'));
  fs.writeFileSync(path.join(cfg, 'okta-group-mapping.json'), JSON.stringify({ all_staff: [{ id: '1', name: 'All Staff' }], departments: { Finance: [{ id: '2', name: 'acme-dept-finance' }] } }));
  const r = auditNames({ env: {}, configDir: cfg, dataDir: cfg, names: ['Zoom Admins', 'acme-zoom'] });
  assert.equal(r.checked, 4);
  assert.deepEqual(r.not_matching.map((x) => [x.name, x.should_be]), [['All Staff', 'acme-all-staff'], ['Zoom Admins', 'acme-app-zoom-admins']]);
  assert.match(r.next, /change request/);
  // the shipped example config follows the rules
  assert.equal(auditNames({ env: {}, configDir: path.join(root, 'config'), dataDir: cfg }).not_matching.length, 0);
});

test('each company can set its own prefix and patterns in config/naming.json', () => {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-names-'));
  fs.writeFileSync(path.join(cfg, 'naming.json'), JSON.stringify({ app: '{co}.{app}', test_app: '{co}.{app}.test', app_group: 'grp-{co}-{app}-{role}', test_group: 'grp-{co}-{app}-testers', dept_group: 'grp-{co}-team-{team}', all_staff: 'grp-{co}-everyone', roles: ['members', 'owners'] }));
  const n = createNaming({ VIT_NAME_PREFIX: 'contoso' }, cfg);
  assert.equal(n.app('Salesforce'), 'contoso.salesforce');
  assert.equal(n.testApp('Salesforce'), 'contoso.salesforce.test');
  assert.equal(n.appGroup('Salesforce', 'owners'), 'grp-contoso-salesforce-owners');
  assert.equal(n.deptGroup('Finance'), 'grp-contoso-team-finance');
  assert.equal(n.check('contoso.salesforce', 'app').ok, true);
  assert.equal(n.check('grp-contoso-salesforce-members', 'group').ok, true);
  assert.equal(n.check('acme-app-salesforce-users', 'group').ok, false);
  assert.equal(n.check('Salesforce Users', 'group').suggestion, 'grp-contoso-salesforce-members');
  assert.match(n.rules.app_groups, /grp-contoso-<app>-<members\|owners>/);
  fs.writeFileSync(path.join(cfg, 'naming.json'), JSON.stringify({ app_group: '{co}-{app}' }));
  assert.throws(() => createNaming({}, cfg), /must contain \{role\}/);
});
