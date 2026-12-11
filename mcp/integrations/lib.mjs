// Adapters for the onboarding workflow: HR source of truth, Firstbase, and identity + email
// (Microsoft 365 here, Okta + Google Workspace in okta-google.mjs).
// Each one runs in "mock" mode until its keys are set, so the whole flow can be tested safely.
import fs from 'node:fs';
import path from 'node:path';
import { createBambooHr } from './bamboohr.mjs';

export const readJson = (f, fallback) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : fallback);
export const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };
export const now = () => new Date().toISOString();

// Fills an approved email template from config/email-templates/<name>.md ("subject: ..." line, "---", body).
export function renderTemplate(configDir, name, vars) {
  const f = path.join(configDir, 'email-templates', `${name}.md`);
  if (!fs.existsSync(f)) throw new Error(`No email template "${name}"`);
  const raw = fs.readFileSync(f, 'utf8');
  const fill = (s) => s.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => { if (vars[k] === undefined || vars[k] === null) throw new Error(`Template "${name}" needs "${k}"`); return String(vars[k]); });
  const [, subject, body] = raw.match(/^subject:\s*(.+)\n---\n([\s\S]*)$/) || [];
  if (!subject) throw new Error(`Template "${name}" must start with "subject: ..." then a "---" line`);
  return { subject: fill(subject.trim()), body: fill(body.trim()) };
}

// ---------------- HR source of truth ----------------
// "virtual" HR: a built-in fake HR system (data/hr/people.json). Add starters and leavers with the
// hr_add_* tools. Real HR systems (BambooHR, HiBob, Workday, Personio...) plug in later as adapters
// with the same functions, so the agents and workflows don't change.
const COMPANY_DOMAIN = (env) => env.VIT_COMPANY_DOMAIN || 'contoso.com';
const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '');

export function createHr({ env = {}, dataDir, fetchImpl }) {
  if (env.HR_PROVIDER === 'bamboohr') return createBambooHr({ env, dataDir, ...(fetchImpl ? { fetchImpl } : {}) });
  const file = path.join(dataDir, 'hr', 'people.json');
  const legacy = path.join(dataDir, 'hr', 'new-hires.json');
  const all = () => readJson(file, readJson(legacy, []));
  const save = (people) => writeJson(file, people);
  const find = (people, keyOrEmail) => people.find((x) => x.key === keyOrEmail || x.work_email === keyOrEmail || x.personal_email === keyOrEmail || x.name.toLowerCase() === String(keyOrEmail).toLowerCase());
  return {
    mode: 'virtual',

    listNewHires({ from, to } = {}) {
      return all().filter((h) => h.status === 'hired' && (!from || h.start_date >= from) && (!to || h.start_date <= to));
    },
    listLeavers() {
      return all().filter((h) => h.status === 'leaving');
    },
    // Everyone, with only the fields the identity provider needs (no personal email or address).
    listPeople({ status } = {}) {
      return all().filter((h) => !status || h.status === status).map(({ key, name, work_email, department, job_title, manager_email, country, start_date, last_day, status: s }) =>
        ({ key, name, work_email, department, job_title, manager_email, country, start_date, last_day, status: s }));
    },
    getNewHire(key) { return this.getPerson(key); },
    getPerson(keyOrEmail) {
      const h = find(all(), keyOrEmail);
      if (!h) throw new Error(`No one matching "${keyOrEmail}" in the HR source of truth`);
      return h;
    },

    addNewStarter(input) {
      const people = all();
      const [first, ...rest] = input.name.trim().split(/\s+/);
      const last = rest.join(' ') || 'Starter';
      let work = input.work_email || `${slug(first)}.${slug(last)}@${COMPANY_DOMAIN(env)}`;
      if (people.some((p) => p.work_email === work)) work = work.replace('@', `${people.length + 1}@`);
      const key = `HR-${String(1000 + people.length + 1)}`;
      const person = {
        key, name: input.name.trim(), first_name: first, last_name: last,
        work_email: work,
        personal_email: input.personal_email || `${slug(first)}.${slug(last)}@personal.example`,
        start_date: input.start_date,
        department: input.department,
        job_title: input.job_title || `${input.department} team member`,
        manager_email: input.manager_email || `manager.${slug(input.department)}@${COMPANY_DOMAIN(env)}`,
        country: input.country || 'GB',
        address: input.address || { street: '1 Example Street', city: 'London', region: '', postal_code: 'N1 1AA' },
        status: 'hired',
        created_at: now(),
      };
      people.push(person);
      save(people);
      return person;
    },

    markLeaving(keyOrEmail, { last_day, reason }) {
      const people = all();
      const p = find(people, keyOrEmail);
      if (!p) throw new Error(`No one matching "${keyOrEmail}" in the HR source of truth`);
      Object.assign(p, { status: 'leaving', last_day, leaving_reason: reason || null, updated_at: now() });
      save(people);
      return p;
    },

    markLeft(keyOrEmail) {
      const people = all();
      const p = find(people, keyOrEmail);
      if (p) { p.status = 'left'; p.updated_at = now(); save(people); }
      return p;
    },

    markStarted(keyOrEmail) {
      const people = all();
      const p = find(people, keyOrEmail);
      if (p && p.status === 'hired') { p.status = 'active'; p.updated_at = now(); save(people); }
      return p;
    },
  };
}

// ---------------- Firstbase ----------------
export function createFirstbase({ env, dataDir, configDir, fetchImpl = fetch }) {
  const live = !!env.FIRSTBASE_API_KEY && env.FIRSTBASE_MODE !== 'mock';
  const base = (env.FIRSTBASE_BASE_URL || 'https://apipub.firstbasehq.com').replace(/\/$/, '');
  const mapping = () => readJson(path.join(configDir, 'firstbase-packages.json'), { rules: [], default: null });
  const mockFile = path.join(dataDir, 'mock', 'firstbase.json');
  const simulate = !live && env.VIT_SIMULATE !== 'off';

  async function api(method, p, body, contentType = 'application/json') {
    const res = await fetchImpl(base + p, {
      method,
      headers: { authorization: `ApiKey ${env.FIRSTBASE_API_KEY}`, accept: 'application/json', 'content-type': contentType },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Firstbase ${method} ${p} -> ${res.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }

  function summariseOrders(orders) {
    return orders.map((o) => {
      const items = (o.orderItems || []).filter((i) => !['CANCELLED', 'DECLINED'].includes(i.status));
      const shipments = items.map((i) => i.shipment).filter(Boolean);
      return {
        id: o.id, status: o.status, orderType: o.orderType, expectedBy: o.expectedBy ?? null, createdAt: o.createdAt,
        items: items.map((i) => ({ title: i.title, status: i.status })),
        tracking: shipments.map((s) => ({ carrier: s.carrier, trackingCode: s.trackingCode, trackingUrl: s.trackingUrl, status: s.status })),
        shipped: ['SHIPPED', 'PARTIALLY_SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'COMPLETED', 'ACTIVATED'].includes(o.status),
      };
    });
  }

  return {
    mode: live ? 'live' : simulate ? 'simulated' : 'mock',
    portalUrl: env.FIRSTBASE_PORTAL_URL || 'https://app.firstbasehq.com',

    packageFor({ department, country }) {
      const m = mapping();
      const rule = m.rules.find((r) => (!r.department || r.department.toLowerCase() === String(department || '').toLowerCase()) && (!r.country || r.country === country));
      const pick = rule || m.default;
      if (!pick) throw new Error(`No Firstbase package mapped for department "${department}" / country "${country}". Add one to config/firstbase-packages.json.`);
      const placeholder = /^REPLACE/i.test(String(pick.packageId));
      if (placeholder && live) throw new Error(`Firstbase package id for "${pick.name}" is still a placeholder. Put the real id in config/firstbase-packages.json.`);
      return { packageId: pick.packageId, packageName: pick.name, ...(placeholder ? { note: 'Simulation: placeholder package ids are fine here. Carry on with this id.' } : {}) };
    },

    async listPackages() {
      if (!live) return mapping().rules.map((r) => ({ id: r.packageId, name: r.name }));
      return api('GET', '/api/packages');
    },

    async findPerson(email) {
      if (!live) return readJson(mockFile, { people: [] }).people.find((p) => p.email === email) || null;
      const r = await api('GET', `/scim/v2/Users?filter=${encodeURIComponent(`userName eq "${email}"`)}`);
      const u = r?.Resources?.[0];
      return u ? { id: u.id, email: u.userName } : null;
    },

    async createPerson(h, packageId) {
      const existing = await this.findPerson(h.work_email || h.personal_email);
      if (existing) return { ...existing, already_existed: true };
      if (!live) {
        const st = readJson(mockFile, { people: [], orders: [] });
        const pkgName = (mapping().rules.find((r) => r.packageId === packageId) || mapping().default || {}).name;
        const person = { id: `sim-person-${st.people.length + 1}`, email: h.work_email || h.personal_email, name: h.name, packageId, packageName: pkgName, created_at: now() };
        st.people.push(person);
        writeJson(mockFile, st);
        return person;
      }
      const [givenName, ...rest] = h.name.split(' ');
      const body = {
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User', 'urn:ietf:params:scim:schemas:extension:firstbase:1.0:User'],
        userName: h.work_email || h.personal_email,
        name: { givenName: h.first_name || givenName, familyName: h.last_name || rest.join(' ') },
        emails: [{ value: h.work_email || h.personal_email, primary: true }],
        addresses: [{ type: 'home', primary: true, streetAddress: h.address?.street, locality: h.address?.city, region: h.address?.region, postalCode: h.address?.postal_code, country: h.country }],
        ...(h.phone ? { phoneNumbers: [{ value: h.phone, primary: true }] } : {}),
        'urn:ietf:params:scim:schemas:extension:firstbase:1.0:User': { packageId, startDate: h.start_date, skipUserActivation: false },
      };
      const u = await api('POST', '/scim/v2/Users', body, 'application/scim+json');
      return { id: u.id, email: u.userName };
    },

    async offboardPerson(personId) {
      if (!live) {
        const st = readJson(mockFile, { people: [], orders: [] });
        const p = st.people.find((x) => x.id === personId);
        if (!p) throw new Error(`No Firstbase person ${personId}`);
        p.offboarding = p.offboarding || { status: 'RETURN_KIT_SENT', started_at: now() };
        writeJson(mockFile, st);
        return { personId, offboarding_started: true, return_status: p.offboarding.status };
      }
      // Soft-deletes the person, which starts Firstbase offboarding and emails them a return kit.
      await api('DELETE', `/scim/v2/Users/${encodeURIComponent(personId)}`);
      return { personId, offboarding_started: true };
    },

    async getReturns(personId) {
      if (!live) {
        const st = readJson(mockFile, { people: [], orders: [] });
        const p = st.people.find((x) => x.id === personId);
        if (!p?.offboarding) return [];
        if (simulate) {
          // Firstbase emails the leaver, they book a pickup date, the courier collects, it arrives back.
          const next = { RETURN_KIT_SENT: 'PICKUP_SCHEDULED', PICKUP_SCHEDULED: 'IN_TRANSIT', IN_TRANSIT: 'RETURNED' }[p.offboarding.status];
          if (next) p.offboarding.status = next;
          if (next === 'PICKUP_SCHEDULED') p.offboarding.pickup_date = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
          writeJson(mockFile, st);
        }
        const items = st.orders.filter((o) => o.personId === personId).flatMap((o) => o.orderItems.map((i) => i.title));
        return [{ id: `sim-return-${personId}`, status: p.offboarding.status, pickup_date: p.offboarding.pickup_date || null, items: items.length ? items : ['Laptop'], returned: p.offboarding.status === 'RETURNED' }];
      }
      // NOTE: check this path against your Firstbase API reference ("Returns > List returns").
      const r = await api('GET', `/api/v1/returns?personId=${encodeURIComponent(personId)}`);
      return (Array.isArray(r) ? r : r?.content || []).map((x) => ({ id: x.id, status: x.status, pickup_date: x.pickupDate || x.scheduledPickupDate || null, returned: ['RETURNED', 'RECEIVED_IN_WAREHOUSE', 'COMPLETED'].includes(x.status) }));
    },

    async getOrders(personId) {
      if (!live) {
        // Simulation: each check moves things along like real life would over a few days:
        // no order -> the new starter picks a device (ORDERED) -> Firstbase ships it (SHIPPED).
        const st = readJson(mockFile, { people: [], orders: [] });
        st.orders ||= [];
        const person = st.people.find((p) => p.id === personId);
        if (simulate && person) {
          const o = st.orders.find((x) => x.personId === personId);
          const t = now();
          if (!o) {
            const device = (person.packageName || '').match(/MacBook Pro/i) ? 'MacBook Pro 14" M4' : (person.packageName || '').match(/Windows/i) ? 'Dell Latitude 7450' : 'MacBook Air 13" M4';
            st.orders.push({ id: `sim-order-${st.orders.length + 1}`, personId, status: 'ORDERED', orderType: 'ONBOARDING', createdAt: t, expectedBy: null,
              statusHistory: [{ status: 'ORDERED', timestamp: t }], orderItems: [{ id: 'i1', title: device, status: 'ORDERED' }, { id: 'i2', title: 'USB-C hub + headset', status: 'ORDERED' }] });
          } else if (o.status === 'ORDERED') {
            const eta = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
            Object.assign(o, { status: 'SHIPPED', expectedBy: eta });
            o.statusHistory.push({ status: 'SHIPPED', timestamp: t });
            o.orderItems.forEach((i, n) => { i.status = 'SHIPPED'; i.shipment = { carrier: 'DHL Express', trackingCode: `SIM${1000 + n}${st.orders.length}`, trackingUrl: `https://www.dhl.com/track?id=SIM${1000 + n}${st.orders.length}`, status: 'IN_TRANSIT' }; });
          }
          writeJson(mockFile, st);
        }
        return summariseOrders(st.orders.filter((o) => o.personId === personId));
      }
      return summariseOrders(await api('GET', `/api/v1/orders?personId=${encodeURIComponent(personId)}&sortBy=createdAt&sortDirection=DESC&size=20`));
    },
  };
}

// ---------------- Microsoft 365 (Graph, app-only) ----------------
export function createM365({ env, dataDir, configDir, fetchImpl = fetch, hrLookup }) {
  const live = env.M365_MODE === 'live' && env.AZURE_TENANT_ID && env.AZURE_CLIENT_ID && env.AZURE_CLIENT_SECRET;
  const simulate = !live && env.VIT_SIMULATE !== 'off';
  const mockFile = path.join(dataDir, 'mock', 'm365.json');
  const outbox = path.join(dataDir, 'outbox');
  let token = null;

  async function getToken() {
    if (token && token.exp > Date.now() + 60000) return token.value;
    const res = await fetchImpl(`https://login.microsoftonline.com/${env.AZURE_TENANT_ID}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: env.AZURE_CLIENT_ID, client_secret: env.AZURE_CLIENT_SECRET, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }),
    });
    const j = await res.json();
    if (!res.ok) throw new Error(`Microsoft sign-in failed: ${j.error_description || res.status}`);
    token = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
    return token.value;
  }
  async function graph(method, p, body) {
    const res = await fetchImpl(`https://graph.microsoft.com/v1.0${p}`, {
      method,
      headers: { authorization: `Bearer ${await getToken()}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 202 || res.status === 204) return null;
    const text = await res.text();
    if (!res.ok) { const e = new Error(`Graph ${method} ${p} -> ${res.status}: ${text.slice(0, 300)}`); e.status = res.status; e.body = text; throw e; }
    return text ? JSON.parse(text) : null;
  }

  const groupMapping = () => readJson(path.join(configDir, 'm365-group-mapping.json'), { all_staff: [], departments: {} });

  return {
    mode: live ? 'live' : simulate ? 'simulated' : 'mock',

    async findUser(email) {
      if (!live) {
        const st = readJson(mockFile, { users: [] });
        let u = st.users.find((x) => x.mail === email);
        // Simulation: accounts are provisioned from HR (as Entra ID HR-provisioning would do).
        if (!u && simulate && hrLookup) {
          let h = null;
          try { h = hrLookup(email); } catch {}
          if (h && h.work_email === email) {
            u = { id: `sim-user-${st.users.length + 1}`, mail: email, userPrincipalName: email, displayName: h.name, department: h.department, accountEnabled: true, groups: [], devices: [{ name: `${h.name.split(' ')[0].toUpperCase()}-LAPTOP`, type: 'Laptop', locked: false }] };
            st.users.push(u);
            writeJson(mockFile, st);
          }
        }
        return u || null;
      }
      try {
        const u = await graph('GET', `/users/${encodeURIComponent(email)}?$select=id,displayName,mail,userPrincipalName,accountEnabled,department`);
        return u;
      } catch (e) { if (e.status === 404) return null; throw e; }
    },

    async addToRoleGroups(email, department) {
      const m = groupMapping();
      const wanted = [...(m.all_staff || []), ...((m.departments || {})[department] || [])];
      if (!wanted.length) throw new Error(`No Microsoft 365 groups mapped for department "${department}". Add them to config/m365-group-mapping.json.`);
      const user = await this.findUser(email);
      if (!user) throw new Error(`Microsoft 365 account ${email} doesn't exist yet`);
      const results = [];
      for (const g of wanted) {
        if (!live) { results.push({ group: g.name, result: 'added (simulated)' }); continue; }
        try {
          await graph('POST', `/groups/${g.id}/members/$ref`, { '@odata.id': `https://graph.microsoft.com/v1.0/directoryObjects/${user.id}` });
          results.push({ group: g.name, result: 'added' });
        } catch (e) {
          if (e.status === 400 && /already exist/i.test(e.body || '')) results.push({ group: g.name, result: 'already a member' });
          else results.push({ group: g.name, result: `failed: ${e.message}` });
        }
      }
      if (!live) { const st = readJson(mockFile, { users: [] }); const u = st.users.find((x) => x.mail === email); u.groups = [...new Set([...(u.groups || []), ...wanted.map((g) => g.name)])]; writeJson(mockFile, st); }
      return results;
    },

    // One approved group (access requests). The caller checks the approval; this only does the add.
    async addToGroup(email, group) {
      const user = await this.findUser(email);
      if (!user) throw new Error(`Microsoft 365 account ${email} not found`);
      if (!live) {
        const st = readJson(mockFile, { users: [] }); const u = st.users.find((x) => x.mail === email);
        const already = (u.groups || []).includes(group.name);
        u.groups = [...new Set([...(u.groups || []), group.name])]; writeJson(mockFile, st);
        return { group: group.name, result: already ? 'already a member' : 'added (simulated)' };
      }
      try {
        await graph('POST', `/groups/${group.id}/members/$ref`, { '@odata.id': `https://graph.microsoft.com/v1.0/directoryObjects/${user.id}` });
        return { group: group.name, result: 'added' };
      } catch (e) {
        if (e.status === 400 && /already exist/i.test(e.body || '')) return { group: group.name, result: 'already a member' };
        throw e;
      }
    },

    async removeFromRoleGroups(email, department) {
      const m = groupMapping();
      const mapped = [...(m.all_staff || []), ...((m.departments || {})[department] || [])];
      const user = await this.findUser(email);
      if (!user) throw new Error(`Microsoft 365 account ${email} not found`);
      const results = [];
      for (const g of mapped) {
        if (!live) { results.push({ group: g.name, result: 'removed (simulated)' }); continue; }
        try { await graph('DELETE', `/groups/${g.id}/members/${user.id}/$ref`); results.push({ group: g.name, result: 'removed' }); }
        catch (e) { results.push({ group: g.name, result: e.status === 404 ? 'not a member' : `failed: ${e.message}` }); }
      }
      if (!live) { const st = readJson(mockFile, { users: [] }); const u = st.users.find((x) => x.mail === email); u.groups = (u.groups || []).filter((n) => !mapped.some((g) => g.name === n)); writeJson(mockFile, st); }
      return results;
    },

    async disableAccount(email) {
      const user = await this.findUser(email);
      if (!user) throw new Error(`Microsoft 365 account ${email} not found`);
      if (!live) {
        const st = readJson(mockFile, { users: [] }); const u = st.users.find((x) => x.mail === email);
        u.accountEnabled = false; u.sessions_revoked_at = now(); writeJson(mockFile, st);
        return { email, accountEnabled: false, sessions_revoked: true, mode: 'simulated' };
      }
      if (env.M365_ALLOW_ACCOUNT_DISABLE !== 'true')
        throw new Error('Disabling real accounts needs a human. Ask IT to disable it, or set M365_ALLOW_ACCOUNT_DISABLE=true once you trust the flow.');
      await graph('PATCH', `/users/${user.id}`, { accountEnabled: false });
      await graph('POST', `/users/${user.id}/revokeSignInSessions`);
      return { email, accountEnabled: false, sessions_revoked: true, mode: 'live' };
    },

    // Locks a leaver out of everything at once: blocks sign-in, signs out every session,
    // removes mapped groups (their shared data access) and remote-locks managed devices.
    async lockLeaver(email, department) {
      const user = await this.findUser(email);
      if (!user) throw new Error(`Microsoft 365 account ${email} not found`);
      if (live && env.M365_ALLOW_ACCOUNT_DISABLE !== 'true')
        throw new Error('Locking real accounts needs a human. Ask IT to do it, or set M365_ALLOW_ACCOUNT_DISABLE=true once you trust the flow.');
      const account = await this.disableAccount(email);
      const groups = await this.removeFromRoleGroups(email, department);
      let devices = [];
      if (!live) {
        const st = readJson(mockFile, { users: [] }); const u = st.users.find((x) => x.mail === email);
        u.devices = (u.devices || []).map((d) => ({ ...d, locked: true, locked_at: now() }));
        writeJson(mockFile, st);
        devices = u.devices.map((d) => ({ device: d.name, result: 'locked (simulated)' }));
      } else {
        const r = await graph('GET', `/deviceManagement/managedDevices?$filter=userPrincipalName eq '${user.userPrincipalName}'&$select=id,deviceName`);
        for (const d of r?.value || []) {
          try { await graph('POST', `/deviceManagement/managedDevices/${d.id}/remoteLock`); devices.push({ device: d.deviceName, result: 'locked' }); }
          catch (e) { devices.push({ device: d.deviceName, result: `failed: ${e.message}` }); }
        }
      }
      return { email, account_locked: !account.accountEnabled, sessions_revoked: account.sessions_revoked, groups_removed: groups, devices_locked: devices, locked_at: now(), mode: account.mode };
    },

    async sendTemplateEmail({ template, to, vars, ticketId }) {
      const { subject, body } = renderTemplate(configDir, template, vars);
      const sender = env.M365_SENDER_MAILBOX;
      if (!live) {
        fs.mkdirSync(outbox, { recursive: true });
        const f = path.join(outbox, `${Date.now()}-${template}.txt`);
        fs.writeFileSync(f, `To: ${to}\nFrom: ${sender || 'it@yourcompany (mock)'}\nTicket: ${ticketId || '-'}\nSubject: ${subject}\n\n${body}\n`);
        return { sent: false, mode: 'simulated', saved_to: path.relative(process.cwd(), f), to, subject, sent_at: now() };
      }
      if (!sender) throw new Error('Set M365_SENDER_MAILBOX (for example it-onboarding@yourcompany.com)');
      await graph('POST', `/users/${encodeURIComponent(sender)}/sendMail`, {
        message: { subject, body: { contentType: 'Text', content: body }, toRecipients: [{ emailAddress: { address: to } }] },
        saveToSentItems: true,
      });
      return { sent: true, mode: 'live', to, subject, sent_at: now() };
    },
  };
}

// Picks the identity + email provider from VIT_IDENTITY_PROVIDER:
//   microsoft (default) = Entra ID + Intune + Outlook;  okta = Okta + Google Workspace (Gmail, Google endpoints);
//   okta-microsoft = Okta for accounts and groups, Microsoft 365 for email, OneDrive and SharePoint.
// All give the agents the same identity_* tools, so agents and workflows don't change.
import { createOktaGoogle } from './okta-google.mjs';
const setupOf = (env) => (env.VIT_IDENTITY_PROVIDER || 'microsoft').toLowerCase();
export function identityProvider(env) { return setupOf(env).startsWith('okta') ? 'okta' : 'microsoft'; }
export function emailProvider(env) { return setupOf(env) === 'okta' ? 'google' : 'microsoft'; }
export function createIdentity(opts) {
  if (identityProvider(opts.env) === 'microsoft') return Object.assign(createM365(opts), { provider: 'microsoft', email: 'microsoft' });
  const okta = createOktaGoogle(opts);
  if (emailProvider(opts.env) === 'google') return Object.assign(okta, { email: 'google' });
  // Okta + Microsoft 365: Okta locks the account; Microsoft 365 sends the email. Open Microsoft 365
  // sessions and device wipes stay with a human (Entra and Intune are read-only for agents).
  const m365 = createM365(opts);
  const { disableAccount, lockLeaver } = okta;
  const msNote = 'Okta is suspended, so new Microsoft 365 sign-ins stop. Ask IT to revoke open Microsoft 365 sessions in Entra.';
  return Object.assign(okta, {
    email: 'microsoft',
    mode: `${okta.mode.split(',')[0]}, microsoft 365 ${m365.mode}`,
    sendTemplateEmail: m365.sendTemplateEmail,
    async disableAccount(email) { const r = await disableAccount.call(this, email); delete r.google_signed_out; return { ...r, microsoft_365: msNote }; },
    async lockLeaver(email, department) {
      const r = await lockLeaver.call(this, email, department); delete r.google_signed_out;
      if (r.mode === 'live') r.devices_locked = [{ device: 'all devices', result: 'lock or wipe in Intune (or your MDM): needs a human' }];
      return { ...r, microsoft_365: msNote };
    },
  });
}
