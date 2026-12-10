import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuth, allowed, cleanProvider, cleanRoleMap, hashPassword, checkPassword, secretKey, totpCode, checkTotp } from '../office/auth.mjs';
import { createSettings, settingsAllowed, whoFrom } from '../office/settings.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const req = (cookie = '', host = 'office.test') => ({ headers: { host, cookie, 'x-forwarded-proto': 'https' }, socket: { remoteAddress: '10.0.0.5' } });
const cookieOf = (setCookies, name) => [].concat(setCookies).find((c) => c.startsWith(name + '='))?.split(';')[0];

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-auth-'));
  for (const rel of ['config', 'claude-config/dot-claude/agents']) fs.cpSync(path.join(repo, rel), path.join(root, rel), { recursive: true });
  for (const rel of ['claude-config/mcp.json', 'CLAUDE.md', '.env.example']) fs.copyFileSync(path.join(repo, rel), path.join(root, rel));
  fs.writeFileSync(path.join(root, '.env'), 'VIT_AI_PROVIDER=claude\n');
  return root;
}

test('groups map to the highest role; domain and email rows work; default can be none', () => {
  const a = createAuth({ root: fixture() });
  const c = { roleMap: [{ group: 'IT-Senior', role: 'senior-it' }, { group: 'it-staff', role: 'it' }, { group: 'domain:contoso.com', role: 'it' }], defaultRole: 'user' };
  assert.equal(a.roleFor({ email: 'sam@fabrikam.com', groups: ['it-senior', 'it-staff'] }, c), 'senior-it');
  assert.equal(a.roleFor({ email: 'lee@contoso.com', groups: [] }, c), 'it');
  assert.equal(a.roleFor({ email: 'x@other.com', groups: ['sales'] }, c), 'user');
  assert.equal(a.roleFor({ email: 'x@other.com', groups: [] }, { ...c, defaultRole: 'none' }), null);
});

test('what each role opens', () => {
  assert.equal(allowed('user', '/portal'), true);
  assert.equal(allowed('user', '/chat/api/send'), true);
  assert.equal(allowed('user', '/'), false);
  assert.equal(allowed('user', '/api/state'), false);
  assert.equal(allowed('it', '/'), true);
  assert.equal(allowed('it', '/api/settings'), false);
  assert.equal(allowed('it', '/settings'), false);
  assert.equal(allowed('senior-it', '/api/settings/key'), true);
});

test('provider fields are checked before they are saved', () => {
  assert.throws(() => cleanProvider('okta', { enabled: true, clientId: 'abc' }), /domain/);
  assert.equal(cleanProvider('okta', { enabled: true, clientId: 'abc', domain: 'https://acme.okta.com/' }).domain, 'acme.okta.com');
  assert.throws(() => cleanProvider('entra', { clientId: 'x', tenant: 'common' }), /tenant/);
  assert.throws(() => cleanProvider('oidc', { clientId: 'x', issuer: 'http://idp.local' }), /https/);
  assert.throws(() => cleanProvider('nope', {}), /Unknown/);
  assert.throws(() => cleanRoleMap([{ group: 'a', role: 'root' }]), /Unknown role/);
});

test('local passwords: scrypt hash, wrong password refused, session cookie carries the role', () => {
  const root = fixture();
  const a = createAuth({ root });
  const h = hashPassword('correct horse battery');
  assert.ok(checkPassword('correct horse battery', h) && !checkPassword('nope', h));
  a.save({ ...a.config(), local: { enabled: true, accounts: [{ user: 'admin', role: 'senior-it', hash: h }] } });
  assert.throws(() => a.localLogin(req(), 'admin', 'wrong'), /Wrong/);
  const { cookies } = a.localLogin(req(), 'admin', 'correct horse battery');
  const u = a.user(req(cookieOf(cookies, 'vit_session')));
  assert.equal(u.role, 'senior-it');
  assert.equal(a.user(req(cookieOf(cookies, 'vit_session').replace(/\.(.)/, (_, c) => `.${c === 'x' ? 'y' : 'x'}`))), null, 'a changed cookie is refused');
  assert.equal(settingsAllowed({ vitUser: u, headers: {}, socket: {} }, {}), true);
  assert.equal(settingsAllowed({ vitUser: { ...u, role: 'it' }, headers: {}, socket: {} }, {}), false);
  assert.equal(whoFrom({ vitUser: u, headers: {} }), 'admin');
});

test('OpenID Connect: start → callback gives a session with the role from the groups claim', async () => {
  const root = fixture();
  fs.appendFileSync(path.join(root, '.env'), `${secretKey('okta')}=shh\n`);
  const issuer = 'https://acme.okta.com';
  let nonce;
  const fetchImpl = async (url, opts = {}) => {
    const json = (o) => ({ ok: true, status: 200, json: async () => o });
    if (url === `${issuer}/.well-known/openid-configuration`) return json({ issuer, authorization_endpoint: `${issuer}/v1/authorize`, token_endpoint: `${issuer}/v1/token` });
    if (url === `${issuer}/v1/token`) {
      const f = new URLSearchParams(opts.body);
      assert.equal(f.get('client_secret'), 'shh');
      assert.ok(f.get('code_verifier'));
      const claims = { iss: issuer, aud: 'cid', nonce, exp: Math.floor(Date.now() / 1000) + 300, sub: 'u1', email: 'maya@acme.com', name: 'Maya', groups: ['IT Senior'] };
      return json({ id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y` });
    }
    throw new Error('unexpected ' + url);
  };
  const a = createAuth({ root, fetchImpl });
  a.save({ ...a.config(), providers: { okta: { enabled: true, clientId: 'cid', domain: 'acme.okta.com' } }, roleMap: [{ group: 'IT Senior', role: 'senior-it' }] });
  assert.deepEqual(a.enabledProviders().map((p) => p.id), ['okta']);
  const s = await a.start(req(), 'okta', '/settings');
  const q = new URL(s.location).searchParams;
  assert.equal(q.get('redirect_uri'), 'https://office.test/auth/callback/okta');
  assert.equal(q.get('code_challenge_method'), 'S256');
  nonce = q.get('nonce');
  const authCookie = s.cookie.split(';')[0];
  await assert.rejects(a.callback(req(authCookie), 'okta', new URLSearchParams({ code: 'c', state: 'forged' })), /expired/);
  const r = await a.callback(req(authCookie), 'okta', new URLSearchParams({ code: 'c', state: q.get('state') }));
  assert.equal(r.location, '/settings');
  const u = a.user(req(cookieOf(r.cookies, 'vit_session')));
  assert.equal(u.email, 'maya@acme.com');
  assert.equal(u.role, 'senior-it');
});

test('Settings > Sign-in saves providers and roles, keeps the secret in .env, and refuses a lock-out', () => {
  const root = fixture();
  const auth = createAuth({ root });
  const s = createSettings({ root, auth, install: () => ({ ok: true, output: '' }) });
  assert.throws(() => s.setSsoProvider('okta', { enabled: true, clientId: 'cid', domain: 'acme.okta.com' }, 't'), /client secret/);
  s.setSsoProvider('okta', { enabled: true, clientId: 'cid', domain: 'acme.okta.com', secret: 'top-secret-value' }, 't');
  const v = s.view().sso;
  const okta = v.providers.find((p) => p.id === 'okta');
  assert.ok(okta.configured && okta.enabled && okta.secretSet);
  assert.ok(!JSON.stringify(v).includes('top-secret-value'), 'the secret never comes back to the page');
  assert.ok(!fs.readFileSync(path.join(root, 'data/sso.json'), 'utf8').includes('top-secret-value'));
  assert.throws(() => s.setSsoLogin({ on: true }, 't'), /reach Settings/);
  s.setSsoRoles({ roleMap: [{ group: 'it-senior', role: 'senior-it' }], defaultRole: 'user' }, 't');
  s.setSsoLogin({ on: true, publicUrl: 'https://itteam.example.com/' }, 't');
  assert.equal(auth.loginOn(), true);
  assert.equal(auth.config().publicUrl, 'https://itteam.example.com');
  assert.throws(() => s.setSsoRoles({ roleMap: [], defaultRole: 'user' }, 't'), /reach Settings/);
  s.addLocalAccount({ user: 'Admin', password: 'a-long-password-1', role: 'senior-it' }, 't');
  assert.deepEqual(s.view().sso.local.accounts, [{ user: 'admin', role: 'senior-it' }]);
  assert.throws(() => s.addLocalAccount({ user: 'x', password: 'short', role: 'it' }, 't'), /12/);
});

test('hosted admin login works on the sign-in page; a half-set provider never shows', () => {
  const root = fixture();
  const a = createAuth({ root, env: { VIT_ADMIN_USER: 'Admin', VIT_ADMIN_PASSWORD_HASH: hashPassword('correct horse battery') } });
  assert.equal(a.loginOn(), true, 'an admin login turns the sign-in page on');
  assert.deepEqual(a.localAccounts().map((x) => [x.user, x.role]), [['admin', 'senior-it']]);
  const s = cookieOf(a.localLogin(req(), 'admin', 'correct horse battery').cookies, 'vit_session');
  assert.equal(a.user(req(s)).role, 'senior-it');
  assert.throws(() => a.localLogin(req(), 'admin', 'wrong'), /Wrong user name or password/);
  const b = createAuth({ root, env: { VIT_ADMIN_PASSWORD_HASH: '$2y$10$caddyhash' } });
  assert.equal(b.localAccounts().length, 0, 'an old Caddy hash is not an office login');
  assert.deepEqual(a.enabledProviders({ providers: { entra: { enabled: true, clientId: 'c', tenant: '' }, google: { enabled: true, clientId: 'g' } } }).map((p) => p.id), ['google']);
});

test('my account: change password, 2FA on, sign-in asks for the code', () => {
  assert.equal(totpCode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59000), '287082', 'RFC 6238 test vector');
  let t = 1_800_000_000_000;
  const root = fixture();
  const a = createAuth({ root, now: () => t, env: { VIT_ADMIN_PASSWORD_HASH: hashPassword('first password 1') } });
  const s1 = cookieOf(a.localLogin(req(), 'admin', 'first password 1').cookies, 'vit_session');
  assert.throws(() => a.changePassword(req(s1), 'nope', 'second password 2'), /current password is wrong/);
  const s2 = cookieOf(a.changePassword(req(s1), 'first password 1', 'second password 2').cookies, 'vit_session');
  assert.equal(a.user(req(s1)), null, 'the old session is signed out');
  assert.equal(a.user(req(s2)).role, 'senior-it');
  const st = a.start2fa(req(s2));
  const both = `${s2}; ${cookieOf(st.cookies, 'vit_totp')}`;
  assert.throws(() => a.confirm2fa(req(both), '000000'), /not right/);
  a.confirm2fa(req(both), totpCode(st.secret, t));
  const step = a.localLogin(req(), 'admin', 'second password 2');
  assert.equal(step.need2fa, true);
  assert.equal(cookieOf(step.cookies, 'vit_session'), undefined, 'no session before the code');
  const pending = cookieOf(step.cookies, 'vit_2fa');
  assert.throws(() => a.localLogin2fa(req(pending), '123456'), /Wrong code/);
  const s3 = cookieOf(a.localLogin2fa(req(pending), totpCode(st.secret, t)).cookies, 'vit_session');
  assert.equal(a.user(req(s3)).name, 'admin');
  assert.ok(checkTotp(st.secret, totpCode(st.secret, t - 30000), t), 'one step of clock drift is fine');
  assert.equal(allowed('user', '/account'), true);
});
