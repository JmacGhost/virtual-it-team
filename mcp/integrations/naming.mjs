import fs from 'node:fs';
import path from 'node:path';
// Naming rules for apps and groups in the identity provider (Okta, Entra ID, Google): lowercase with hyphens.
//   apps            <co>-<app>               test copy: <co>-<app>-test
//   app groups      <co>-app-<app>-<role>    role: users | admins   (test copy: <co>-app-<app>-test-users)
//   department      <co>-dept-<team>
//   everyone        <co>-all-staff
// <co> is VIT_NAME_PREFIX in .env (a short company name, e.g. acme).
const ROLES = ['users', 'admins'];
const part = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function createNaming(env = {}) {
  const co = part(env.VIT_NAME_PREFIX || 'acme');
  if (!/^[a-z][a-z0-9]{1,14}$/.test(co)) throw new Error(`VIT_NAME_PREFIX "${env.VIT_NAME_PREFIX}" should be a short company name: letters and digits, 2 to 15 characters, e.g. acme.`);
  const strip = (s) => part(s).replace(new RegExp(`^${co}-`), '');
  const app = (name) => { const a = strip(name).replace(/^(app|dept)-/, '').replace(/-test$/, ''); if (!a) throw new Error('App name is empty.'); return a; };
  const names = {
    prefix: co,
    app: (name) => `${co}-${app(name)}`,
    testApp: (name) => `${co}-${app(name)}-test`,
    appGroup: (name, role = 'users') => { if (!ROLES.includes(role)) throw new Error(`Role is ${ROLES.join(' or ')}.`); return `${co}-app-${app(name)}-${role}`; },
    testGroup: (name) => `${co}-app-${app(name)}-test-users`,
    deptGroup: (team) => `${co}-dept-${strip(team).replace(/^dept-/, '')}`,
    allStaff: () => `${co}-all-staff`,
    testUser: (name, domain) => `${co}-${app(name)}-test@${domain}`,
  };
  const seg = '[a-z0-9]+(?:-[a-z0-9]+)*';
  const RX = {
    app: new RegExp(`^${co}-(?!app-|dept-|all-staff$)${seg}$`),
    app_group: new RegExp(`^${co}-app-${seg}-(?:${ROLES.join('|')})$`),
    dept_group: new RegExp(`^${co}-dept-${seg}$`),
    all_staff: new RegExp(`^${co}-all-staff$`),
  };
  // What kind of name is it, and does it follow the rules? Returns a suggestion when it doesn't.
  function check(name, kind) {
    const n = String(name || '');
    const isGroup = kind === 'group' || kind === 'app_group' || kind === 'dept_group' || (!kind && /(^|[^a-z])(users?|admins?|group|team|dept|staff|members)([^a-z]|$)/i.test(n));
    const kinds = kind === 'group' ? ['app_group', 'dept_group', 'all_staff'] : kind ? [kind] : Object.keys(RX);
    const match = kinds.find((k) => RX[k].test(n));
    if (match) return { name: n, ok: true, kind: match };
    const problems = [];
    if (n !== n.toLowerCase()) problems.push('use lowercase');
    if (/[\s._]/.test(n)) problems.push('use hyphens, not spaces, dots or underscores');
    if (!part(n).startsWith(`${co}-`)) problems.push(`start with "${co}-"`);
    const p = part(n);
    let suggestion;
    if (/all[- ]?staff|everyone|all[- ]?employees/.test(p)) suggestion = names.allStaff();
    else if (/sso-test-/.test(p)) suggestion = names.testGroup(p.replace(/.*sso-test-/, ''));
    else if (kind === 'dept_group' || (!kind || isGroup) && /(^|-)dept-/.test(p)) suggestion = names.deptGroup(p.replace(/.*dept-/, ''));
    else if (kind === 'app_group' || (isGroup && !/(^|-)dept-/.test(p))) {
      const role = /admin/.test(p) ? 'admins' : 'users';
      const base = strip(p).replace(/^app-/, '').replace(/-?(users?|admins?|members?|group|team|access)$/g, '').replace(/^sso-test-/, '') || p;
      suggestion = kind === 'app_group' || /sso|app|users?|admins?|access/.test(p) ? names.appGroup(base, role) : names.deptGroup(base);
    } else suggestion = names.app(p);
    if (!problems.length) problems.push(isGroup || kind === 'app_group' ? `groups are ${co}-app-<app>-users|admins, ${co}-dept-<team> or ${co}-all-staff` : `apps are ${co}-<app>`);
    return { name: n, ok: false, kind: kind || 'unknown', problems, suggestion };
  }
  return { ...names, check, rules: { apps: `${co}-<app> (test copy ${co}-<app>-test)`, app_groups: `${co}-app-<app>-users | ${co}-app-<app>-admins`, department_groups: `${co}-dept-<team>`, everyone: `${co}-all-staff`, style: 'lowercase letters, digits and hyphens only' } };
}

// Look through the names the team knows about (group mappings, requestable access, SSO apps, plus any names passed in,
// e.g. read from the identity provider) and list every one that breaks the rules, with the name it should have.
export function auditNames({ env = {}, configDir, dataDir, names = [] }) {
  const n = createNaming(env);
  const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  const found = [];
  const walk = (o, where) => {
    if (Array.isArray(o)) return o.forEach((x) => walk(x, where));
    if (o && typeof o === 'object') { if (typeof o.name === 'string' && 'id' in o) found.push({ name: o.name, kind: 'group', where }); Object.values(o).forEach((x) => walk(x, where)); }
  };
  for (const f of ['m365-group-mapping.json', 'okta-group-mapping.json']) walk(read(path.join(configDir, f)), `config/${f}`);
  for (const it of read(path.join(configDir, 'requestable-access.json'))?.items || [])
    for (const k of ['group_name', 'm365_group_name', 'okta_group_name']) if (it[k]) found.push({ name: it[k], kind: 'group', where: `config/requestable-access.json (${it.name})` });
  for (const a of Object.values(read(path.join(dataDir, 'sso-apps.json'))?.apps || {})) {
    found.push({ name: a.status === 'released' ? a.prod_app || a.app : a.test_app || a.app, kind: 'app', where: `SSO app ${a.app}` });
    if (a.test_group?.name) found.push({ name: a.test_group.name, kind: 'group', where: `SSO app ${a.app} (test group)` });
    for (const g of a.release_groups || []) found.push({ name: g, kind: 'group', where: `SSO app ${a.app} (release group)` });
  }
  for (const x of names) found.push(typeof x === 'string' ? { name: x, kind: undefined, where: 'given' } : { ...x, where: x.where || 'given' });
  const results = found.map((f) => ({ ...n.check(f.name, f.kind), where: f.where }));
  const bad = results.filter((r) => !r.ok);
  return {
    prefix: n.prefix, rules: n.rules, checked: results.length, ok: results.length - bad.length,
    not_matching: bad.map(({ name, where, problems, suggestion }) => ({ name, where, problems, should_be: suggestion })),
    next: bad.length ? 'Renaming a group or app in the identity provider is a change: raise one change request for senior IT listing each old and new name. Config files can be updated by a person once the rename is done.' : 'All names follow the rules.',
  };
}
