// BambooHR as the HR source of truth, read-only, through its REST API with an API key.
// No BambooHR app is needed, so it also works on a trial account (where apps can't be installed).
// Switched on with HR_PROVIDER=bamboohr plus BAMBOOHR_SUBDOMAIN and BAMBOOHR_API_KEY (Settings > Keys).
//
// It has the same functions as the virtual HR in lib.mjs, so the agents and workflows don't change.
// Reads are synchronous from a local copy (data/hr/bamboohr.json); refresh() fetches a new one from BambooHR
// at most once a minute. HR changes (new starters, leavers) are made by HR in BambooHR, never by the team.
import fs from 'node:fs';
import path from 'node:path';

const FIELDS = ['id', 'employeeNumber', 'firstName', 'lastName', 'preferredName', 'displayName', 'workEmail', 'homeEmail', 'department', 'jobTitle',
  'supervisorEmail', 'hireDate', 'terminationDate', 'status', 'location', 'country'];
const slug = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '');
const day = (d) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) && !d.startsWith('0000') ? d.slice(0, 10) : null);

// "United Kingdom" -> "GB" (Entra's usageLocation needs the two-letter ISO code)
// Node also knows retired and special region codes (DD East Germany, SU, YU, EU, UN, ZZ, UK...): never use those.
const NOT_ISO = new Set('AC AN BU CP CQ CS DD DG DY EA EU EZ FX HV IC NH QO RH SU TA TP UK UN VD XA XB XK YD YU ZR ZZ'.split(' '));
let COUNTRIES = null;
export function countryCode(name) {
  const n = String(name || '').trim();
  if (!n) return null;
  if (!COUNTRIES) {
    COUNTRIES = { UK: 'GB', 'GREAT BRITAIN': 'GB', ENGLAND: 'GB', SCOTLAND: 'GB', WALES: 'GB', 'NORTHERN IRELAND': 'GB', USA: 'US', 'UNITED STATES OF AMERICA': 'US' };
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      if (NOT_ISO.has(code)) continue;
      try { const full = names.of(code); if (full && full !== code) { COUNTRIES[full.toUpperCase()] ??= code; COUNTRIES[code] ??= code; } } catch {}
    }
  }
  return COUNTRIES[n.toUpperCase()] || null; // aliases first ("UK" is GB), then real two-letter codes and English names
}

export function bambooSubdomain(v) {
  return String(v || '').trim().replace(/^https?:\/\//, '').replace(/\.bamboohr\.com.*$/i, '').replace(/\/.*$/, '');
}

export function createBambooHr({ env = {}, dataDir, fetchImpl = fetch, today = () => new Date().toISOString().slice(0, 10) }) {
  const sub = bambooSubdomain(env.BAMBOOHR_SUBDOMAIN);
  const missing = [!sub && 'BAMBOOHR_SUBDOMAIN', !env.BAMBOOHR_API_KEY && 'BAMBOOHR_API_KEY'].filter(Boolean);
  const site = sub ? `https://${sub}.bamboohr.com` : 'BambooHR';
  const file = path.join(dataDir, 'hr', 'bamboohr.json');
  const every = Math.max(10, Number(env.BAMBOOHR_REFRESH_SEC) || 60) * 1000;
  // the domain the team's sign-in names use: a BambooHR work email in another domain isn't used for the account
  const domain = String(env.HRSYNC_UPN_DOMAIN || env.VIT_COMPANY_DOMAIN || '').trim().toLowerCase();
  let fetchedAt = 0, error = null;

  const readCopy = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  function raw() {
    const c = readCopy();
    if (c) return c.employees || [];
    if (missing.length) throw new Error(`BambooHR isn't connected yet. Senior IT needs to add ${missing.join(' and ')} in Settings > Keys.`);
    throw new Error(`BambooHR hasn't been read yet${error ? `: ${error}` : ''}.`);
  }

  function toPerson(e, taken) {
    const first = (e.preferredName || e.firstName || '').trim(), last = (e.lastName || '').trim();
    const t = today(), start = day(e.hireDate), end = day(e.terminationDate);
    const status = e.status === 'Inactive' || (end && end < t) ? 'left' : end ? 'leaving' : start && start > t ? 'hired' : 'active';
    const given = String(e.workEmail || '').trim().toLowerCase();
    let work = given && (!domain || given.endsWith(`@${domain}`)) ? given : null;
    if (!work && domain && first && last) {
      work = `${slug(first)}.${slug(last)}@${domain}`;
      if (taken.has(work)) work = `${slug(first)}.${slug(last)}.${e.id}@${domain}`;
    }
    if (work) taken.add(work);
    return {
      key: `BHR-${e.id}`, source: 'bamboohr', bamboohr_id: String(e.id), employee_number: e.employeeNumber || null,
      name: e.displayName || `${first} ${last}`.trim(), first_name: first, last_name: last,
      work_email: work, bamboohr_work_email: given || null,
      personal_email: (e.homeEmail || '').trim() || null, // only for the approved welcome email, never sent to the IdP
      department: e.department || null, job_title: e.jobTitle || null, manager_email: (e.supervisorEmail || '').toLowerCase() || null,
      location: e.location || null, country: countryCode(e.country), country_name: e.country || null,
      start_date: start, last_day: end, status,
    };
  }
  // BambooHR work emails come first, so a generated one never takes a real one's address
  function all() {
    const list = raw(), taken = new Set();
    const order = [...list].sort((a, b) => (b.workEmail ? 1 : 0) - (a.workEmail ? 1 : 0));
    const byId = new Map(order.map((e) => [e.id, toPerson(e, taken)]));
    return list.map((e) => byId.get(e.id));
  }
  const find = (people, who) => {
    const w = String(who || '').trim().toLowerCase();
    return people.find((p) => p.key.toLowerCase() === w || p.bamboohr_id === w || (p.employee_number && String(p.employee_number).toLowerCase() === w) || p.work_email === w || p.bamboohr_work_email === w || p.name.toLowerCase() === w);
  };
  const readOnly = (what) => { throw new Error(`BambooHR is the HR source of truth, so ${what} is done by HR in BambooHR (${site}), not by the team. Ask HR on the ticket; the team picks it up from BambooHR within a minute.`); };

  return {
    mode: missing.length ? 'bamboohr (not connected)' : 'bamboohr (live, read-only)',
    provider: 'bamboohr', site, missing,

    async refresh({ force = false } = {}) {
      if (missing.length) return { refreshed: false, missing };
      // the copy on disk counts too, so every process (tools, listener, office page) shares one read a minute
      let copyAt = 0; try { copyAt = fs.statSync(file).mtimeMs; } catch {}
      if (!force && Date.now() - Math.max(fetchedAt, copyAt) < every) return { refreshed: false, at: readCopy()?.at };
      const r = await fetchImpl(`${site}/api/v1/reports/custom?format=JSON&onlyCurrent=false`, {
        method: 'POST',
        headers: { authorization: `Basic ${Buffer.from(`${env.BAMBOOHR_API_KEY}:x`).toString('base64')}`, accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Virtual IT Team HR sync', fields: FIELDS }),
      });
      if (!r.ok) {
        error = r.status === 401 || r.status === 403 ? `BambooHR refused the API key (${r.status}). Check BAMBOOHR_API_KEY in Settings > Keys and that the key's owner can see employees.`
          : r.status === 404 ? `BambooHR doesn't know the company "${sub}" (404). BAMBOOHR_SUBDOMAIN is the part before .bamboohr.com.`
            : `BambooHR answered ${r.status}.`;
        throw new Error(error);
      }
      const j = await r.json();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), site, employees: j.employees || [] }, null, 2));
      fetchedAt = Date.now(); error = null;
      return { refreshed: true, people: (j.employees || []).length };
    },
    status() { const c = readCopy(); return { provider: 'bamboohr', site, connected: !missing.length, missing_keys: missing, last_read: c?.at || null, people: c?.employees?.length ?? null, error }; },

    listNewHires({ from, to } = {}) { return all().filter((h) => h.status === 'hired' && (!from || h.start_date >= from) && (!to || h.start_date <= to)); },
    listLeavers() { return all().filter((h) => h.status === 'leaving'); },
    listPeople({ status } = {}) {
      return all().filter((h) => !status || h.status === status).map(({ key, name, work_email, department, job_title, manager_email, country, start_date, last_day, status: s }) =>
        ({ key, name, work_email, department, job_title, manager_email, country, start_date, last_day, status: s }));
    },
    getNewHire(key) { return this.getPerson(key); },
    getPerson(who) {
      const p = find(all(), who);
      if (!p) throw new Error(`No one matching "${who}" in BambooHR`);
      return p;
    },

    addNewStarter() { readOnly('adding a new starter'); },
    markLeaving() { readOnly('recording a leaver'); },
    // status follows BambooHR's dates, so the end of a workflow changes nothing there
    markStarted(who) { const p = find(all(), who); return p && { ...p, note: 'BambooHR decides the status from the hire date; nothing was changed there.' }; },
    markLeft(who) { const p = find(all(), who); return p && { ...p, note: 'BambooHR decides the status from the termination date; nothing was changed there.' }; },
  };
}
