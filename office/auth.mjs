// Office sign-in: any of several identity providers (Google, GitHub, Okta, Auth0, JumpCloud, Microsoft Entra,
// any OpenID Connect provider) plus Local accounts, switched on in ⚙️ Settings > Sign-in.
// Who may do what comes from the person's groups at the provider, mapped to three office roles:
//   senior-it = the office and Settings, it = the office, user = the Ask IT portal only.
// The setup lives in data/sso.json (no secrets: client secrets go in .env and are referenced as ${KEY}).
// Sessions are signed cookies; nothing about a session is kept on the server.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readEnv } from '../scripts/connect.mjs';

export const ROLES = ['senior-it', 'it', 'user'];
const RANK = { 'senior-it': 3, it: 2, user: 1 };
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

// The providers the Sign-in page offers. `issuer` builds the OpenID Connect address from the fields;
// `groupsClaim` is where the provider puts the person's groups in its sign-in token (it can be changed).
export const PROVIDERS = {
  google: { name: 'Google', kind: 'oidc', fields: ['allowedDomains'], issuer: () => 'https://accounts.google.com', scopes: 'openid email profile', groupsClaim: '',
    help: 'Google Cloud console > APIs & Services > Credentials > OAuth client (Web). Google sends no groups: map people by domain:yourcompany.com or by email address.' },
  github: { name: 'GitHub', kind: 'github', fields: ['allowedOrgs'], scopes: 'read:user user:email read:org',
    help: 'GitHub > Settings > Developer settings > OAuth Apps. Groups are your organisations and teams, written org or org/team.' },
  okta: { name: 'Okta', kind: 'oidc', fields: ['domain', 'authServer'], issuer: (c) => `https://${c.domain}${c.authServer ? `/oauth2/${c.authServer}` : ''}`, scopes: 'openid email profile groups', groupsClaim: 'groups',
    help: 'Okta admin > Applications > Create App Integration > OIDC, Web. Add a groups claim (filter: matches regex .*) so Okta sends group names.' },
  auth0: { name: 'Auth0', kind: 'oidc', fields: ['domain'], issuer: (c) => `https://${c.domain}/`, scopes: 'openid email profile', groupsClaim: 'https://virtual-it-team/groups',
    help: 'Auth0 > Applications > Regular Web Application. Auth0 sends groups or roles only through an Action that adds them as a custom claim: put that claim name here.' },
  jumpcloud: { name: 'JumpCloud', kind: 'oidc', fields: [], issuer: () => 'https://oauth.id.jumpcloud.com/', scopes: 'openid email profile groups', groupsClaim: 'memberOf',
    help: 'JumpCloud > SSO Applications > Custom OIDC App. Tick "Include group attribute" and use the same attribute name here.' },
  entra: { name: 'Microsoft Entra', kind: 'oidc', fields: ['tenant'], issuer: (c) => `https://login.microsoftonline.com/${c.tenant}/v2.0`, scopes: 'openid email profile', groupsClaim: 'groups',
    help: 'Entra admin center > App registrations > New registration (Web). Token configuration > Add groups claim. Entra sends group IDs unless you choose names; app roles arrive in the roles claim.' },
  oidc: { name: 'Other (OIDC)', kind: 'oidc', fields: ['issuer'], issuer: (c) => c.issuer, scopes: 'openid email profile', groupsClaim: 'groups',
    help: 'Any provider that speaks OpenID Connect: Keycloak, Authentik, Ping, OneLogin, Google Workspace via Cloud Identity, and more. Give its issuer address.' },
};
export const FIELD_LABELS = {
  clientId: 'Client ID', allowedDomains: 'Allowed email domains (comma-separated, empty = any)', allowedOrgs: 'Allowed GitHub organisations (comma-separated, empty = any)',
  domain: 'Domain (like yourcompany.okta.com)', authServer: 'Authorization server (empty = the org server, or "default")', tenant: 'Tenant ID (Directory ID)',
  issuer: 'Issuer address (https://…)', groupsClaim: 'Groups claim name', label: 'Button label (optional)',
};
export const secretKey = (id) => `VIT_SSO_${id.toUpperCase()}_CLIENT_SECRET`;

const OPTIONAL_FIELDS = new Set(['authServer', 'allowedDomains']);
const b64u = (b) => Buffer.from(b).toString('base64url');
const list = (s) => String(s || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);

export function createAuth({ root, env: envOverride = null, now = () => Date.now(), fetchImpl = (...a) => fetch(...a) } = {}) {
  const file = path.join(root, 'data', 'sso.json');
  const envFile = path.join(root, '.env');
  const env = () => envOverride || { ...process.env, ...(fs.existsSync(envFile) ? readEnv(fs.readFileSync(envFile, 'utf8')) : {}) };

  function config() {
    let c = {};
    try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* not set up yet */ }
    return { on: false, publicUrl: '', providers: {}, local: { enabled: true, accounts: [] }, roleMap: [], defaultRole: 'user', sessionHours: 12, ...c };
  }
  function save(c) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  }

  // the key that signs cookies: VIT_SESSION_SECRET, or one made once and kept in data/
  let secretCache = null;
  function secret() {
    if (env().VIT_SESSION_SECRET) return env().VIT_SESSION_SECRET;
    if (secretCache) return secretCache;
    const f = path.join(root, 'data', 'session-secret');
    if (!fs.existsSync(f)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 }); }
    return (secretCache = fs.readFileSync(f, 'utf8').trim());
  }
  const sign = (obj) => { const p = b64u(JSON.stringify(obj)); return `${p}.${crypto.createHmac('sha256', secret()).update(p).digest('base64url')}`; };
  function unsign(v) {
    const [p, s] = String(v || '').split('.');
    if (!p || !s) return null;
    const want = crypto.createHmac('sha256', secret()).update(p).digest();
    const got = Buffer.from(s, 'base64url');
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    try { const o = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')); return o.exp > now() ? o : null; } catch { return null; }
  }
  const cookies = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';').map((x) => x.trim().split('=')).filter((x) => x[0]).map(([k, ...v]) => [k, v.join('=')]));
  const secure = (req) => baseUrl(req).startsWith('https://');
  const cookie = (req, name, value, maxAge) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure(req) ? '; Secure' : ''}`;

  // on: the office asks everyone to sign in. VIT_OFFICE_LOGIN=off in .env always wins (to get back in).
  function loginOn() {
    const e = String(env().VIT_OFFICE_LOGIN || '').toLowerCase();
    if (e === 'off') return false;
    return e === 'on' || !!config().on || !!hostAdmin();
  }
  // The hosted office's own admin login (sh scripts/host-password.sh puts VIT_ADMIN_USER and a scrypt hash in .env):
  // a senior IT Local account that needs no setup, so the office asks for it on its own sign-in page.
  function hostAdmin() {
    const hash = String(env().VIT_ADMIN_PASSWORD_HASH || '');
    if (!hash.startsWith('scrypt$')) return null;
    return { user: String(env().VIT_ADMIN_USER || 'admin').trim().toLowerCase(), role: 'senior-it', hash };
  }
  function localAccounts(c = config()) {
    const list = c.local?.enabled !== false ? [...(c.local?.accounts || [])] : [];
    const h = hostAdmin();
    if (h && !list.some((a) => a.user === h.user)) list.push(h);
    return list;
  }
  function baseUrl(req) {
    const c = config();
    if (c.publicUrl) return c.publicUrl.replace(/\/+$/, '');
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || (req.socket?.encrypted ? 'https' : 'http');
    return `${proto}://${req.headers['x-forwarded-host'] || req.headers.host}`;
  }
  // A signed cookie is only good while what it stands for still exists: a Local account that was removed, or had its
  // password or role changed, and a provider that was switched off, sign the person out at their next click.
  const pwTag = (hash) => crypto.createHash('sha256').update(String(hash)).digest('base64url').slice(0, 12);
  function user(req) {
    const s = unsign(cookies(req).vit_session);
    if (!s) return null;
    const c = config();
    if (s.provider === 'local') {
      const a = localAccounts(c).find((x) => `local:${x.user}` === s.sub);
      return a && a.role === s.role && pwTag(a.hash) === s.pw ? s : null;
    }
    return c.providers?.[s.provider]?.enabled ? s : null;
  }

  // the person's role: the highest role any of their groups (or their email / domain) maps to
  function roleFor({ email = '', groups = [] }, c = config()) {
    const have = new Set([...groups.map((g) => String(g).toLowerCase()), email.toLowerCase(), email.includes('@') ? `domain:${email.split('@')[1].toLowerCase()}` : ''].filter(Boolean));
    let best = c.defaultRole === 'none' ? null : c.defaultRole || 'user';
    for (const r of c.roleMap || []) if (have.has(String(r.group).toLowerCase()) && (!best || RANK[r.role] > RANK[best])) best = r.role;
    return best;
  }

  function enabledProviders(c = config()) {
    // a provider shows only once its required fields are filled (an empty Microsoft tenant used to give "Invalid URL")
    const ready = (id, p) => (PROVIDERS[id].fields || []).filter((f) => !OPTIONAL_FIELDS.has(f)).every((f) => String(p[f] || '').trim());
    return Object.entries(c.providers || {}).filter(([id, p]) => PROVIDERS[id] && p.enabled && p.clientId && ready(id, p)).map(([id, p]) => ({ id, name: p.label || PROVIDERS[id].name }));
  }

  const discovery = new Map();
  async function discover(issuer) {
    const hit = discovery.get(issuer);
    if (hit && hit.at > now() - 3600e3) return hit.doc;
    const r = await fetchImpl(issuer.replace(/\/+$/, '') + '/.well-known/openid-configuration');
    if (!r.ok) throw new Error(`Could not read the provider's OpenID settings (HTTP ${r.status})`);
    const doc = await r.json();
    if (String(doc.issuer).replace(/\/+$/, '') !== issuer.replace(/\/+$/, '')) throw new Error('The provider answered with a different issuer');
    discovery.set(issuer, { at: now(), doc });
    return doc;
  }

  // GET /auth/start/<provider>: off to the provider, with state, nonce and PKCE in a short-lived signed cookie
  async function start(req, id, next = '/') {
    const c = config(); const p = c.providers?.[id]; const def = PROVIDERS[id];
    if (!def || !p?.enabled || !p.clientId) throw new Error('That sign-in is not switched on');
    const state = b64u(crypto.randomBytes(18)), nonce = b64u(crypto.randomBytes(18)), verifier = b64u(crypto.randomBytes(32));
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const redirect = `${baseUrl(req)}/auth/callback/${id}`;
    let authUrl;
    if (def.kind === 'github') authUrl = 'https://github.com/login/oauth/authorize';
    else authUrl = (await discover(def.issuer(p))).authorization_endpoint;
    const q = new URLSearchParams({ client_id: p.clientId, redirect_uri: redirect, response_type: 'code', scope: def.scopes, state, code_challenge: challenge, code_challenge_method: 'S256', ...(def.kind === 'oidc' ? { nonce } : {}) });
    const safeNext = /^\/(?!\/)/.test(next) ? next : '/';
    return { location: `${authUrl}?${q}`, cookie: cookie(req, 'vit_auth', sign({ id, state, nonce, verifier, next: safeNext, exp: now() + 600e3 }), 600) };
  }

  // GET /auth/callback/<provider>: swap the code for the person's identity and groups, then a session
  async function callback(req, id, params) {
    const pending = unsign(cookies(req).vit_auth);
    if (!pending || pending.id !== id || !params.get('state') || params.get('state') !== pending.state) throw new Error('This sign-in expired or did not start here. Try again.');
    if (params.get('error')) throw new Error(`The provider said: ${params.get('error_description') || params.get('error')}`);
    const c = config(); const p = c.providers?.[id]; const def = PROVIDERS[id];
    if (!def || !p?.enabled) throw new Error('That sign-in is not switched on');
    const clientSecret = env()[secretKey(id)] || '';
    const redirect = `${baseUrl(req)}/auth/callback/${id}`;
    const form = new URLSearchParams({ grant_type: 'authorization_code', code: params.get('code') || '', redirect_uri: redirect, client_id: p.clientId, client_secret: clientSecret, code_verifier: pending.verifier });
    let who;
    if (def.kind === 'github') who = await githubUser(form, p);
    else who = await oidcUser(form, p, def, pending.nonce);
    const role = roleFor(who, c);
    if (!role) throw new Error(`${who.email || who.name} signed in, but none of their groups has a role here. Ask senior IT to map one in Settings > Sign-in.`);
    const hours = Number(c.sessionHours) || 12;
    const session = sign({ sub: who.sub, name: who.name || who.email, email: who.email, role, provider: id, exp: now() + hours * 3600e3 });
    return { location: pending.next || '/', cookies: [cookie(req, 'vit_session', session, hours * 3600), cookie(req, 'vit_auth', '', 0)], user: { ...who, role } };
  }

  async function oidcUser(form, p, def, nonce) {
    const d = await discover(def.issuer(p));
    const r = await fetchImpl(d.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form.toString() });
    const t = await r.json().catch(() => ({}));
    if (!r.ok || !t.id_token) throw new Error(`The provider refused the sign-in: ${t.error_description || t.error || `HTTP ${r.status}`}`);
    // the token came straight from the provider's token address over HTTPS, so its claims are checked, not its signature (OIDC Core 3.1.3.7)
    const claims = JSON.parse(Buffer.from(String(t.id_token).split('.')[1] || '', 'base64url').toString('utf8') || '{}');
    const aud = [].concat(claims.aud || []);
    if (String(claims.iss).replace(/\/+$/, '') !== String(d.issuer).replace(/\/+$/, '') || !aud.includes(p.clientId) || claims.nonce !== nonce || !(claims.exp * 1000 > now())) throw new Error('The sign-in token did not check out');
    let info = claims;
    if (d.userinfo_endpoint && t.access_token && !claims.email) {
      const u = await fetchImpl(d.userinfo_endpoint, { headers: { authorization: `Bearer ${t.access_token}` } });
      if (u.ok) info = { ...(await u.json()), ...claims };
    }
    const email = String(info.email || info.preferred_username || info.upn || '').toLowerCase();
    if (info.email_verified === false) throw new Error('That email address is not verified at the provider');
    const domains = list(p.allowedDomains);
    if (domains.length && !domains.includes(email.split('@')[1]) && !domains.includes(String(info.hd || '').toLowerCase())) throw new Error(`${email} is not from an allowed domain`);
    const claim = p.groupsClaim ?? def.groupsClaim;
    const groups = [...[].concat(claim ? info[claim] || [] : []), ...[].concat(info.roles || [])].map(String);
    return { sub: String(info.sub), email, name: info.name || email, groups };
  }

  async function githubUser(form, p) {
    const r = await fetchImpl('https://github.com/login/oauth/access_token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form.toString() });
    const t = await r.json().catch(() => ({}));
    if (!t.access_token) throw new Error(`GitHub refused the sign-in: ${t.error_description || t.error || `HTTP ${r.status}`}`);
    const gh = async (u) => { const x = await fetchImpl(`https://api.github.com${u}`, { headers: { authorization: `Bearer ${t.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'virtual-it-team' } }); return x.ok ? x.json() : []; };
    const [me, emails, orgs, teams] = await Promise.all([gh('/user'), gh('/user/emails'), gh('/user/orgs?per_page=100'), gh('/user/teams?per_page=100')]);
    const email = String((Array.isArray(emails) && (emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified))?.email) || '').toLowerCase();
    const groups = [...(Array.isArray(orgs) ? orgs.map((o) => o.login) : []), ...(Array.isArray(teams) ? teams.map((x) => `${x.organization?.login}/${x.slug}`) : [])].map((g) => g.toLowerCase());
    const allowed = list(p.allowedOrgs);
    if (allowed.length && !groups.some((g) => allowed.includes(g))) throw new Error(`${me.login} is not in an allowed GitHub organisation`);
    return { sub: `github:${me.id}`, email, name: me.name || me.login, groups };
  }

  // Local accounts: a user name, a role, and a scrypt hash of the password
  const tries = new Map();
  function localLogin(req, username, password) {
    const c = config();
    const accounts = localAccounts(c);
    if (!accounts.length) throw new Error('Local sign-in is switched off');
    const ip = req.socket?.remoteAddress || '';
    const t = tries.get(ip) || { n: 0, at: now() };
    if (now() - t.at > 900e3) { t.n = 0; t.at = now(); }
    if (t.n >= 10) throw new Error('Too many tries. Wait 15 minutes.');
    const a = accounts.find((x) => x.user === String(username || '').trim().toLowerCase());
    if (!a || !checkPassword(String(password || ''), a.hash)) { t.n++; tries.set(ip, t); throw new Error('Wrong user name or password'); }
    tries.delete(ip);
    // with 2FA on, the password only earns a 5-minute "now type your code" step
    if (a.totp) return { need2fa: true, cookies: [cookie(req, 'vit_2fa', sign({ user: a.user, pw: pwTag(a.hash), exp: now() + 300e3 }), 300)] };
    return { cookies: [session(req, a, c)] };
  }
  function session(req, a, c = config()) {
    const hours = Number(c.sessionHours) || 12;
    return cookie(req, 'vit_session', sign({ sub: `local:${a.user}`, name: a.user, email: a.user, role: a.role, provider: 'local', pw: pwTag(a.hash), exp: now() + hours * 3600e3 }), hours * 3600);
  }
  function localLogin2fa(req, code) {
    const p = unsign(cookies(req).vit_2fa);
    if (!p) throw new Error('That took too long. Sign in again.');
    const ip = req.socket?.remoteAddress || '';
    const t = tries.get(ip) || { n: 0, at: now() };
    if (t.n >= 10) throw new Error('Too many tries. Wait 15 minutes.');
    const a = localAccounts().find((x) => x.user === p.user);
    if (!a || pwTag(a.hash) !== p.pw || !a.totp || !checkTotp(a.totp, code, now())) { t.n++; tries.set(ip, t); throw new Error('Wrong code'); }
    tries.delete(ip);
    return { cookies: [session(req, a), cookie(req, 'vit_2fa', '', 0)] };
  }

  // ── My account (any signed-in Local account): change the password, switch 2FA on or off
  function myAccount(req) {
    const s = user(req);
    if (!s || s.provider !== 'local') return null;
    return localAccounts().find((x) => `local:${x.user}` === s.sub) || null;
  }
  function saveAccount(a) { // a hosted admin (from .env) is copied into Local accounts the first time it changes
    const c = config();
    const rest = (c.local?.accounts || []).filter((x) => x.user !== a.user);
    c.local = { ...(c.local || {}), enabled: c.local?.enabled !== false, accounts: [...rest, a] };
    save(c);
  }
  function changePassword(req, current, next) {
    const a = myAccount(req);
    if (!a) throw new Error('Only Local accounts have a password here. Sign in with one first.');
    if (!checkPassword(String(current || ''), a.hash)) throw new Error('Your current password is wrong');
    if (String(next || '').length < 12) throw new Error('Use a password of 12 characters or more');
    const updated = { ...a, hash: hashPassword(String(next)) };
    saveAccount(updated);
    return { cookies: [session(req, updated)] }; // other devices are signed out; this one stays in
  }
  function start2fa(req) {
    const a = myAccount(req);
    if (!a) throw new Error('Sign in with a Local account first');
    const secret = base32(crypto.randomBytes(20));
    const label = encodeURIComponent(`Virtual IT Team:${a.user}`);
    return { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=Virtual%20IT%20Team&digits=6&period=30`,
      cookies: [cookie(req, 'vit_totp', sign({ user: a.user, secret, exp: now() + 600e3 }), 600)] };
  }
  function confirm2fa(req, code) {
    const a = myAccount(req), p = unsign(cookies(req).vit_totp);
    if (!a || !p || p.user !== a.user) throw new Error('Start again: press Set up 2FA');
    if (!checkTotp(p.secret, code, now())) throw new Error('That code is not right. Check the time on your phone and try the next code.');
    saveAccount({ ...a, totp: p.secret });
    return { cookies: [cookie(req, 'vit_totp', '', 0)] };
  }
  function disable2fa(req, code) {
    const a = myAccount(req);
    if (!a?.totp) throw new Error('2FA is not on');
    if (!checkTotp(a.totp, code, now())) throw new Error('Wrong code');
    const { totp, ...rest } = a;
    saveAccount(rest);
    return {};
  }
  const logout = (req) => [cookie(req, 'vit_session', '', 0)];

  return { config, save, loginOn, baseUrl, user, roleFor, enabledProviders, localAccounts, start, callback, localLogin, localLogin2fa, logout, sign, unsign,
    myAccount, changePassword, start2fa, confirm2fa, disable2fa };
}

// 2FA: time-based codes (RFC 6238, the kind Google Authenticator, Microsoft Authenticator and 1Password make)
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf) { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)]; return out; }
function unbase32(s) { let bits = ''; for (const ch of String(s).toUpperCase().replace(/[^A-Z2-7]/g, '')) bits += B32.indexOf(ch).toString(2).padStart(5, '0'); return Buffer.from((bits.match(/.{8}/g) || []).map((x) => parseInt(x, 2))); }
export function totpCode(secret, t = Date.now()) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(t / 30000)));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
export function checkTotp(secret, code, t = Date.now()) {
  const c = String(code || '').replace(/\s/g, '');
  return /^\d{6}$/.test(c) && [-30000, 0, 30000].some((d) => totpCode(secret, t + d) === c);
}

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${crypto.scryptSync(pw, salt, 32).toString('base64')}`;
}
export function checkPassword(pw, stored) {
  const [k, salt, hash] = String(stored || '').split('$');
  if (k !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), want.length);
  return crypto.timingSafeEqual(got, want);
}

// What a role may open. Anything not listed is the office (it and senior-it).
export function allowed(role, pathname) {
  if (!role) return false;
  if (pathname === '/account' || pathname === '/account.html' || pathname === '/account.js') return true; // everyone manages their own account
  if (pathname === '/api/settings' || pathname.startsWith('/api/settings/') || pathname === '/settings' || pathname === '/settings.js') return role === 'senior-it';
  if (role === 'user') return pathname === '/portal' || pathname === '/chat/api/messages' || pathname === '/chat/api/send' || pathname === '/chat/api/ask';
  return true;
}

// The edits Settings > Sign-in makes, checked here so the page can't store anything odd.
export function cleanProvider(id, input = {}) {
  const def = PROVIDERS[id];
  if (!def) throw new Error(`Unknown provider ${id}`);
  const out = { enabled: !!input.enabled, clientId: String(input.clientId || '').trim().slice(0, 300) };
  if (input.label) out.label = String(input.label).replace(/[\n\r<>]/g, '').trim().slice(0, 40);
  for (const f of [...def.fields, ...(def.kind === 'oidc' ? ['groupsClaim'] : [])]) {
    let v = String(input[f] ?? '').trim();
    if (f === 'domain' && v) { v = v.replace(/^https?:\/\//, '').replace(/\/.*$/, ''); if (!HOST.test(v)) throw new Error('The domain should look like yourcompany.okta.com'); }
    if (f === 'tenant' && v && !/^[0-9a-f-]{36}$|^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v)) throw new Error('Use the tenant ID (a GUID) or the tenant domain, not common or organizations');
    if (f === 'issuer' && v) { let u; try { u = new URL(v); } catch { throw new Error('The issuer should be an https address'); } if (u.protocol !== 'https:') throw new Error('The issuer should be an https address'); v = u.href.replace(/\/+$/, ''); }
    if (f === 'authServer' && v && !/^[\w-]{1,60}$/.test(v)) throw new Error('The authorization server is a name like default');
    if (f === 'groupsClaim' && v && !/^[\w:/.#-]{1,120}$/.test(v)) throw new Error('The groups claim is a name like groups');
    out[f] = v.slice(0, 300);
  }
  if (out.enabled) {
    if (!out.clientId) throw new Error('Add the client ID before switching it on');
    for (const f of def.fields.filter((x) => ['domain', 'tenant', 'issuer'].includes(x))) if (!out[f]) throw new Error(`Add the ${FIELD_LABELS[f].replace(/ \(.*/, '').toLowerCase()} before switching it on`);
  }
  return out;
}
export function cleanRoleMap(rows = [], defaultRole = 'user') {
  if (!['none', ...ROLES].includes(defaultRole)) throw new Error('Unknown default role');
  const map = (Array.isArray(rows) ? rows : []).map((r) => ({ group: String(r.group || '').trim().slice(0, 200), role: r.role })).filter((r) => r.group);
  for (const r of map) if (!ROLES.includes(r.role)) throw new Error(`Unknown role for ${r.group}`);
  if (map.length > 200) throw new Error('Too many group rows');
  return { roleMap: map, defaultRole };
}
