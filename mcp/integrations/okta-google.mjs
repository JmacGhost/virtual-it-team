// Identity + email adapter for companies on Okta (identity, groups, sign-in) and Google Workspace
// (Gmail, Google sessions, mobile devices). Same functions as the Microsoft 365 adapter in lib.mjs,
// so the agents' identity_* tools and the workflows work the same on either setup.
//
// Okta:   OKTA_MODE=live, OKTA_ORG_URL, OKTA_API_TOKEN (read-only admin + Group Membership Admin)
// Google: GOOGLE_MODE=live, GOOGLE_SERVICE_ACCOUNT_FILE (JSON key with domain-wide delegation),
//         GOOGLE_ADMIN_EMAIL (an admin the service account acts as), GOOGLE_SENDER_MAILBOX
// Without keys everything is simulated in data/mock/okta.json and data/outbox/.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readJson, writeJson, now, renderTemplate } from './lib.mjs';

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

export function createOktaGoogle({ env, dataDir, configDir, fetchImpl = fetch, hrLookup }) {
  const oktaLive = env.OKTA_MODE === 'live' && env.OKTA_ORG_URL && env.OKTA_API_TOKEN;
  const googleLive = env.GOOGLE_MODE === 'live' && env.GOOGLE_SERVICE_ACCOUNT_FILE && env.GOOGLE_ADMIN_EMAIL;
  const simulate = env.VIT_SIMULATE !== 'off';
  const mockFile = path.join(dataDir, 'mock', 'okta.json');
  const outbox = path.join(dataDir, 'outbox');
  const allowLock = env.OKTA_ALLOW_ACCOUNT_LOCK === 'true';
  const modeOf = (live) => (live ? 'live' : simulate ? 'simulated' : 'mock');
  const mock = () => readJson(mockFile, { users: [] });

  // ---- Okta API ----
  async function okta(method, p, body) {
    const res = await fetchImpl(`${env.OKTA_ORG_URL.replace(/\/$/, '')}/api/v1${p}`, {
      method,
      headers: { authorization: `SSWS ${env.OKTA_API_TOKEN}`, accept: 'application/json', 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return null;
    const text = await res.text();
    if (!res.ok) { const e = new Error(`Okta ${method} ${p} -> ${res.status}: ${text.slice(0, 300)}`); e.status = res.status; e.body = text; throw e; }
    return text ? JSON.parse(text) : null;
  }

  // ---- Google APIs (service account with domain-wide delegation) ----
  const tokens = {};
  async function googleToken(subject, scope) {
    const k = `${subject}|${scope}`;
    if (tokens[k] && tokens[k].exp > Date.now() + 60000) return tokens[k].value;
    const key = JSON.parse(fs.readFileSync(env.GOOGLE_SERVICE_ACCOUNT_FILE, 'utf8'));
    const iat = Math.floor(Date.now() / 1000);
    const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64url(JSON.stringify({ iss: key.client_email, sub: subject, scope, aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600 }));
    const sig = b64url(crypto.createSign('RSA-SHA256').update(`${head}.${claims}`).sign(key.private_key));
    const res = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claims}.${sig}` }),
    });
    const j = await res.json();
    if (!res.ok) throw new Error(`Google sign-in failed: ${j.error_description || j.error || res.status}`);
    tokens[k] = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
    return j.access_token;
  }
  async function google(method, url, { subject = env.GOOGLE_ADMIN_EMAIL, scope, body } = {}) {
    const res = await fetchImpl(url, {
      method,
      headers: { authorization: `Bearer ${await googleToken(subject, scope)}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return null;
    const text = await res.text();
    if (!res.ok) { const e = new Error(`Google ${method} ${new URL(url).pathname} -> ${res.status}: ${text.slice(0, 300)}`); e.status = res.status; throw e; }
    return text ? JSON.parse(text) : null;
  }
  const DIR = 'https://admin.googleapis.com/admin/directory/v1';
  const SCOPE_USERS = 'https://www.googleapis.com/auth/admin.directory.user.security';
  const SCOPE_DEVICES = 'https://www.googleapis.com/auth/admin.directory.device.mobile.action https://www.googleapis.com/auth/admin.directory.device.mobile.readonly';

  const groupMapping = () => readJson(path.join(configDir, 'okta-group-mapping.json'), { all_staff: [], departments: {} });
  const mapped = (department) => { const m = groupMapping(); return [...(m.all_staff || []), ...((m.departments || {})[department] || [])]; };

  return {
    provider: 'okta',
    mode: `okta ${modeOf(oktaLive)}, google ${modeOf(googleLive)}`,

    async findUser(email) {
      if (!oktaLive) {
        const st = mock();
        let u = st.users.find((x) => x.mail === email);
        // Simulation: accounts are provisioned from HR (as Okta HR-driven provisioning would do).
        if (!u && simulate && hrLookup) {
          let h = null;
          try { h = hrLookup(email); } catch {}
          if (h && h.work_email === email) {
            u = { id: `sim-okta-${st.users.length + 1}`, mail: email, login: email, displayName: h.name, department: h.department, status: 'ACTIVE', accountEnabled: true, groups: [], devices: [{ name: `${h.name.split(' ')[0].toUpperCase()}-LAPTOP`, type: 'Laptop', locked: false }] };
            st.users.push(u);
            writeJson(mockFile, st);
          }
        }
        return u || null;
      }
      try {
        const u = await okta('GET', `/users/${encodeURIComponent(email)}`);
        return { id: u.id, mail: u.profile.email, login: u.profile.login, displayName: `${u.profile.firstName} ${u.profile.lastName}`.trim(), department: u.profile.department, status: u.status, accountEnabled: u.status === 'ACTIVE' };
      } catch (e) { if (e.status === 404) return null; throw e; }
    },

    async addToRoleGroups(email, department) {
      const wanted = mapped(department);
      if (!wanted.length) throw new Error(`No Okta groups mapped for department "${department}". Add them to config/okta-group-mapping.json.`);
      const user = await this.findUser(email);
      if (!user) throw new Error(`Okta account ${email} doesn't exist yet`);
      const results = [];
      for (const g of wanted) {
        if (!oktaLive) { results.push({ group: g.name, result: 'added (simulated)' }); continue; }
        try { await okta('PUT', `/groups/${g.id}/users/${user.id}`); results.push({ group: g.name, result: 'added' }); }
        catch (e) { results.push({ group: g.name, result: `failed: ${e.message}` }); }
      }
      if (!oktaLive) { const st = mock(); const u = st.users.find((x) => x.mail === email); u.groups = [...new Set([...(u.groups || []), ...wanted.map((g) => g.name)])]; writeJson(mockFile, st); }
      return results;
    },

    // One approved group (access requests). The caller checks the approval; this only does the add.
    async addToGroup(email, group) {
      const user = await this.findUser(email);
      if (!user) throw new Error(`Okta account ${email} not found`);
      if (!oktaLive) {
        const st = mock(); const u = st.users.find((x) => x.mail === email);
        const already = (u.groups || []).includes(group.name);
        u.groups = [...new Set([...(u.groups || []), group.name])]; writeJson(mockFile, st);
        return { group: group.name, result: already ? 'already a member' : 'added (simulated)' };
      }
      await okta('PUT', `/groups/${group.id}/users/${user.id}`);
      return { group: group.name, result: 'added' };
    },

    async removeFromRoleGroups(email, department) {
      const groups = mapped(department);
      const user = await this.findUser(email);
      if (!user) throw new Error(`Okta account ${email} not found`);
      const results = [];
      for (const g of groups) {
        if (!oktaLive) { results.push({ group: g.name, result: 'removed (simulated)' }); continue; }
        try { await okta('DELETE', `/groups/${g.id}/users/${user.id}`); results.push({ group: g.name, result: 'removed' }); }
        catch (e) { results.push({ group: g.name, result: e.status === 404 ? 'not a member' : `failed: ${e.message}` }); }
      }
      if (!oktaLive) { const st = mock(); const u = st.users.find((x) => x.mail === email); u.groups = (u.groups || []).filter((n) => !groups.some((g) => g.name === n)); writeJson(mockFile, st); }
      return results;
    },

    // Suspends the Okta user (reversible: unsuspend brings them back), ends Okta sessions and tokens,
    // and signs them out of Google so open Gmail/Drive sessions stop too.
    async disableAccount(email) {
      const user = await this.findUser(email);
      if (!user) throw new Error(`Okta account ${email} not found`);
      if (oktaLive && !allowLock)
        throw new Error('Locking real accounts needs a human. Ask IT to suspend it in Okta, or set OKTA_ALLOW_ACCOUNT_LOCK=true once you trust the flow.');
      if (!oktaLive) {
        const st = mock(); const u = st.users.find((x) => x.mail === email);
        Object.assign(u, { status: 'SUSPENDED', accountEnabled: false, sessions_revoked_at: now() }); writeJson(mockFile, st);
      } else {
        await okta('POST', `/users/${user.id}/lifecycle/suspend`);
        await okta('DELETE', `/users/${user.id}/sessions?oauthTokens=true`);
      }
      let google_signed_out = !oktaLive ? 'simulated' : 'Google not connected: sign them out in the Google Admin console';
      if (oktaLive && googleLive) { await google('POST', `${DIR}/users/${encodeURIComponent(email)}/signOut`, { scope: SCOPE_USERS }); google_signed_out = true; }
      return { email, accountEnabled: false, sessions_revoked: true, google_signed_out, mode: modeOf(oktaLive) };
    },

    // Locks a leaver out of everything at once: suspends Okta, ends sessions, signs out of Google,
    // removes mapped groups and blocks their Google-managed phones and tablets.
    // Laptops are locked in your MDM (Jamf, Kandji, Intune...), which isn't connected here.
    async lockLeaver(email, department) {
      const user = await this.findUser(email);
      if (!user) throw new Error(`Okta account ${email} not found`);
      if (oktaLive && !allowLock)
        throw new Error('Locking real accounts needs a human. Ask IT to do it, or set OKTA_ALLOW_ACCOUNT_LOCK=true once you trust the flow.');
      const account = await this.disableAccount(email);
      const groups = await this.removeFromRoleGroups(email, department);
      let devices = [];
      if (oktaLive && !googleLive) {
        devices = [{ device: 'all devices', result: 'Google not connected: block phones in Google Admin and lock laptops in your MDM' }];
      } else if (!oktaLive) {
        const st = mock(); const u = st.users.find((x) => x.mail === email);
        if (u) { u.devices = (u.devices || []).map((d) => ({ ...d, locked: true, locked_at: now() })); writeJson(mockFile, st); devices = u.devices.map((d) => ({ device: d.name, result: 'locked (simulated)' })); }
      } else {
        const r = await google('GET', `${DIR}/customer/my_customer/devices/mobile?query=${encodeURIComponent(`email:${email}`)}`, { scope: SCOPE_DEVICES });
        for (const d of r?.mobiledevices || []) {
          try { await google('POST', `${DIR}/customer/my_customer/devices/mobile/${d.resourceId}/action`, { scope: SCOPE_DEVICES, body: { action: 'block' } }); devices.push({ device: d.model || d.deviceId, result: 'blocked' }); }
          catch (e) { devices.push({ device: d.model || d.deviceId, result: `failed: ${e.message}` }); }
        }
        devices.push({ device: 'laptops', result: 'lock in your MDM (not connected)' });
      }
      return { email, account_locked: !account.accountEnabled, sessions_revoked: account.sessions_revoked, google_signed_out: account.google_signed_out, groups_removed: groups, devices_locked: devices, locked_at: now(), mode: account.mode };
    },

    async sendTemplateEmail({ template, to, vars, ticketId }) {
      const { subject, body } = renderTemplate(configDir, template, vars);
      const sender = env.GOOGLE_SENDER_MAILBOX;
      if (!googleLive) {
        fs.mkdirSync(outbox, { recursive: true });
        const f = path.join(outbox, `${Date.now()}-${template}.txt`);
        fs.writeFileSync(f, `To: ${to}\nFrom: ${sender || 'it@yourcompany (mock Gmail)'}\nTicket: ${ticketId || '-'}\nSubject: ${subject}\n\n${body}\n`);
        return { sent: false, mode: 'simulated', saved_to: path.relative(process.cwd(), f), to, subject, sent_at: now() };
      }
      if (!sender) throw new Error('Set GOOGLE_SENDER_MAILBOX (for example it-onboarding@yourcompany.com)');
      const mime = [`From: ${sender}`, `To: ${to}`, `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset="UTF-8"', '', body].join('\r\n');
      await google('POST', `https://gmail.googleapis.com/gmail/v1/users/${encodeURIComponent(sender)}/messages/send`, { subject: sender, scope: 'https://www.googleapis.com/auth/gmail.send', body: { raw: b64url(mime) } });
      return { sent: true, mode: 'live', to, subject, sent_at: now() };
    },
  };
}
