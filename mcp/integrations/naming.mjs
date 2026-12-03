import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Naming rules for apps and groups in the identity provider (Okta, Entra ID, Google).
// A template: each company sets its prefix (VIT_NAME_PREFIX in .env) and can change any pattern in config/naming.json.
// Defaults:
//   apps            {co}-{app}               test copy: {co}-{app}-test
//   app groups      {co}-app-{app}-{role}    role: users | admins   (test copy: {co}-app-{app}-test-users)
//   department      {co}-dept-{team}
//   everyone        {co}-all-staff
export const DEFAULT_PATTERNS = {
  app: '{co}-{app}', test_app: '{co}-{app}-test', app_group: '{co}-app-{app}-{role}', test_group: '{co}-app-{app}-test-users',
  dept_group: '{co}-dept-{team}', all_staff: '{co}-all-staff', test_user: '{co}-{app}-test', roles: ['users', 'admins'],
};
const defaultConfigDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../config');
const part = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function loadPatterns(configDir = defaultConfigDir) {
  let user = {};
  try { user = JSON.parse(fs.readFileSync(path.join(configDir, 'naming.json'), 'utf8')); } catch {}
  const p = { ...DEFAULT_PATTERNS };
  for (const k of Object.keys(DEFAULT_PATTERNS)) if (user[k] !== undefined) p[k] = user[k];
  for (const k of ['app', 'test_app', 'app_group', 'test_group']) if (!p[k].includes('{app}')) throw new Error(`config/naming.json: "${k}" must contain {app}.`);
  if (!p.app_group.includes('{role}')) throw new Error('config/naming.json: "app_group" must contain {role}.');
  if (!p.dept_group.includes('{team}')) throw new Error('config/naming.json: "dept_group" must contain {team}.');
  if (!Array.isArray(p.roles) || !p.roles.length) throw new Error('config/naming.json: "roles" must list at least one role.');
  return p;
}

export function createNaming(env = {}, configDir) {
  const co = part(env.VIT_NAME_PREFIX || 'acme');
  if (!/^[a-z][a-z0-9]{1,14}$/.test(co)) throw new Error(`VIT_NAME_PREFIX "${env.VIT_NAME_PREFIX}" should be a short company name: letters and digits, 2 to 15 characters, e.g. acme.`);
  const P = loadPatterns(configDir || env.VIT_CONFIG_DIR || defaultConfigDir);
  const ROLES = P.roles.map(part);
  const fill = (tpl, v) => tpl.replace(/\{(\w+)\}/g, (_, k) => (k === 'co' ? co : v[k] ?? ''));
  // the words the patterns themselves add (app, dept, test, users...) are stripped when guessing the app or team in a name
  const literals = new Set([...Object.entries(P).filter(([k]) => k !== 'roles').flatMap(([, t]) => t.replace(/\{\w+\}/g, ' ').split(/[^a-z0-9]+/i)), ...ROLES, 'group', 'team', 'access', 'members', 'user', 'users', 'admin', 'admins', 'app', 'dept', 'test', 'sso'].map((w) => w.toLowerCase()).filter(Boolean));
  const base = (name) => part(name).split('-').filter((w, i, a) => !(i === 0 && w === co && a.length > 1) && !literals.has(w)).join('-');
  const app = (name) => { const a = base(name) || part(name); if (!a) throw new Error('App name is empty.'); return a; };
  const names = {
    prefix: co, patterns: P,
    app: (name) => fill(P.app, { app: app(name) }),
    testApp: (name) => fill(P.test_app, { app: app(name) }),
    appGroup: (name, role = ROLES[0]) => { if (!ROLES.includes(role)) throw new Error(`Role is ${ROLES.join(' or ')}.`); return fill(P.app_group, { app: app(name), role }); },
    testGroup: (name) => fill(P.test_group, { app: app(name) }),
    deptGroup: (team) => fill(P.dept_group, { team: base(team) || part(team) }),
    allStaff: () => fill(P.all_staff, {}),
    testUser: (name, domain) => `${fill(P.test_user, { app: app(name) })}@${domain}`,
  };
  const seg = '[a-z0-9]+(?:[-._][a-z0-9]+)*';
  const rx = (tpl) => new RegExp(`^${esc(tpl).replace(/\\\{co\\\}/g, esc(co)).replace(/\\\{(app|team)\\\}/g, seg).replace(/\\\{role\\\}/g, `(?:${ROLES.map(esc).join('|')})`)}$`);
  const RX = { all_staff: rx(P.all_staff), test_group: rx(P.test_group), app_group: rx(P.app_group), dept_group: rx(P.dept_group), test_app: rx(P.test_app), app: rx(P.app) };
  const GROUP_KINDS = ['all_staff', 'test_group', 'app_group', 'dept_group'], APP_KINDS = ['test_app', 'app'];
  const kindOf = (n, kinds) => kinds.find((k) => RX[k].test(n));
  // an app name mustn't be a group name in disguise, and vice versa
  const looksGroup = (n) => !!kindOf(n, GROUP_KINDS);

  function check(name, kind) {
    const n = String(name || '');
    const isGroup = ['group', 'app_group', 'dept_group'].includes(kind) || (!kind && /(^|[^a-z])(users?|admins?|group|team|dept|staff|members)([^a-z]|$)/i.test(n));
    const kinds = kind === 'group' ? GROUP_KINDS : kind === 'app' ? APP_KINDS : kind ? [kind] : isGroup ? GROUP_KINDS : [...APP_KINDS, ...GROUP_KINDS];
    const match = kindOf(n, kinds);
    if (match && !(APP_KINDS.includes(match) && looksGroup(n))) return { name: n, ok: true, kind: match === 'test_group' ? 'app_group' : match === 'test_app' ? 'app' : match };
    const problems = [];
    if (n !== n.toLowerCase()) problems.push('use lowercase');
    if (/\s/.test(n)) problems.push('no spaces');
    const p = part(n);
    if (!p.startsWith(`${co}-`) && !n.toLowerCase().startsWith(co)) problems.push(`start with "${co}"`);
    let suggestion;
    if (/all-?staff|everyone|all-?employees/.test(p)) suggestion = names.allStaff();
    else if (/sso-test|(^|-)test-users?$/.test(p)) suggestion = names.testGroup(p);
    else if (kind === 'dept_group' || (isGroup && /(^|-)(dept|department|team)(-|$)/.test(p) && kind !== 'app_group')) suggestion = names.deptGroup(p);
    else if (isGroup) suggestion = names.appGroup(p, ROLES.find((r) => p.includes(r.replace(/s$/, ''))) && /admin/.test(p) ? ROLES.find((r) => /admin/.test(r)) || ROLES[0] : ROLES[0]);
    else suggestion = /(^|-)test$/.test(p) ? names.testApp(p) : names.app(p);
    if (!problems.length) problems.push(isGroup ? `groups are ${P.app_group}, ${P.dept_group} or ${P.all_staff}` : `apps are ${P.app}`);
    return { name: n, ok: false, kind: kind || (isGroup ? 'group' : 'unknown'), problems, suggestion };
  }
  const show = (t) => fill(t, { app: '<app>', team: '<team>', role: `<${ROLES.join('|')}>` });
  return { ...names, check, rules: { apps: `${show(P.app)} (test copy ${show(P.test_app)})`, app_groups: show(P.app_group), test_group: show(P.test_group), department_groups: show(P.dept_group), everyone: show(P.all_staff), set_in: 'VIT_NAME_PREFIX in .env and the patterns in config/naming.json' } };
}

// Look through the names the team knows about (group mappings, requestable access, SSO apps, plus any names passed in,
// e.g. read from the identity provider) and list every one that breaks the rules, with the name it should have.
export function auditNames({ env = {}, configDir, dataDir, names = [] }) {
  const n = createNaming(env, configDir);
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
