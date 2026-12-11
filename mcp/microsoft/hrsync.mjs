// HR -> Microsoft Entra account creation, for joiners in the HR source of truth (BambooHR or the virtual HR).
// It has its own Entra app and keys (MS_TENANT_ID, HRSYNC_CLIENT_ID, HRSYNC_CLIENT_SECRET) with one permission,
// User.ReadWrite.All, so the agents' own Microsoft app never gets the power to create or change people.
//
// Every account is a change request for senior IT: request() writes down exactly what will be created from HR,
// apply() takes only the change number and creates that, so nothing can be altered between approval and change.
// It never deletes, disables, resets passwords, gives licences, groups or admin roles.
// The first password is random and thrown away: a person sets one in Entra and gives it to the starter.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const NEED = ['User.ReadWrite.All'];
const q = (s) => encodeURIComponent(String(s).replace(/'/g, "''"));
// a strong first password nobody will ever see (Entra needs one to create the account)
export const throwawayPassword = () => `${crypto.randomBytes(18).toString('base64url')}!a9A`;

export function createHrSync({ env = process.env, configDir, hr, sd, raiseChange, finish, fetchImpl = fetch }) {
  // switched on in Settings > Keys (HRSYNC_MODE=live), then its keys
  const missing = [...(env.HRSYNC_MODE === 'live' ? [] : ['HRSYNC_MODE=live']), ...['MS_TENANT_ID', 'HRSYNC_CLIENT_ID', 'HRSYNC_CLIENT_SECRET'].filter((k) => !env[k])];
  const design = () => { try { return JSON.parse(fs.readFileSync(path.join(configDir, 'hr-idp-sync.json'), 'utf8')); } catch { return {}; } };
  let token = null;
  async function signIn() {
    if (missing.length) throw new Error(`The HR sync to Entra isn't set up yet. Senior IT needs to add ${missing.join(', ')} in Settings > Keys.`);
    if (token && token.exp > Date.now() + 60e3) return token.value;
    const r = await fetchImpl(`https://login.microsoftonline.com/${env.MS_TENANT_ID}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: env.HRSYNC_CLIENT_ID, client_secret: env.HRSYNC_CLIENT_SECRET, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Microsoft didn't accept the HR sync keys: ${String(j.error_description || r.status).split(/\r?\n/)[0]}`);
    token = { value: j.access_token, exp: Date.now() + (j.expires_in || 3000) * 1000 };
    return token.value;
  }
  async function graph(method, p, body, allow = []) {
    const r = await fetchImpl(p.startsWith('https://') ? p : `https://graph.microsoft.com/v1.0${p}`, { method, headers: { authorization: `Bearer ${await signIn()}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const t = r.status === 204 ? '' : await r.text();
    if (r.ok) return t ? JSON.parse(t) : null;
    if (allow.includes(r.status)) return { failed: r.status, text: t };
    let why = t.slice(0, 300); try { why = JSON.parse(t).error.message; } catch {}
    if (r.status === 403) throw new Error(`Microsoft refused this (403): ${why} The Virtual IT HR Sync app needs User.ReadWrite.All with admin consent.`);
    if (r.status === 400 && /domain/i.test(why)) throw new Error(`Microsoft refused the sign-in name: ${why} The domain after @ must be one your tenant owns (Entra > Domain names). Set HRSYNC_UPN_DOMAIN, or VIT_COMPANY_DOMAIN, to it.`);
    throw new Error(`Microsoft ${method} ${p.split('?')[0]} failed (${r.status}): ${why}`);
  }
  const SEL = '$select=id,displayName,userPrincipalName,mail,employeeId,accountEnabled';
  async function findUser({ upn, employeeId }) {
    if (employeeId) { const r = await graph('GET', `/users?$filter=employeeId eq '${q(employeeId)}'&${SEL}`); if (r.value[0]) return r.value[0]; }
    if (upn) { const u = await graph('GET', `/users/${encodeURIComponent(upn)}?${SEL}`, null, [404]); if (u?.id) return u; }
    return null;
  }
  async function everyone() {
    const out = []; let next = `/users?${SEL}&$top=999`;
    while (next) { const r = await graph('GET', next); out.push(...r.value); next = r['@odata.nextLink'] || null; }
    return out;
  }
  const daysTo = (d) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`)) / 864e5);
  const ahead = () => Number(design().timing?.create_days_before_start ?? 5);

  return {
    configured: !missing.length, missing,

    async status() {
      if (missing.length) return { connected: false, missing_keys: missing };
      const t = await signIn();
      let roles = []; try { roles = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).roles || []; } catch {}
      return { connected: true, live: true, hr: hr.mode, permissions: roles, missing_permissions: NEED.filter((x) => !roles.includes(x)), more_than_needed: roles.filter((x) => !NEED.includes(x)) };
    },

    // Who in HR should have an Entra account by now and hasn't. Read-only.
    async check() {
      await hr.refresh?.();
      const people = hr.listPeople().filter((p) => p.status === 'active' || (p.status === 'hired' && p.start_date && daysTo(p.start_date) <= ahead()));
      const users = await everyone();
      const byEmp = new Map(users.filter((u) => u.employeeId).map((u) => [u.employeeId, u]));
      const byUpn = new Map(users.map((u) => [String(u.userPrincipalName).toLowerCase(), u]));
      const missingAccounts = [], matched = [];
      for (const p of people) {
        const u = byEmp.get(p.key) || (p.work_email && byUpn.get(p.work_email));
        if (u) matched.push({ key: p.key, name: p.name, entra: u.userPrincipalName, linked_by: byEmp.has(p.key) ? 'employeeId' : 'sign-in name only (employeeId not set)' });
        else missingAccounts.push({ key: p.key, name: p.name, status: p.status, start_date: p.start_date, would_be: p.work_email || '(no work email: HR needs a first and last name, and the company domain must be set)' });
      }
      return { hr: hr.mode, checked: people.length, create_days_before_start: ahead(), missing_accounts: missingAccounts, matched, next: missingAccounts.length ? 'Raise one hrsync_request_account per person (one change request each) for senior IT.' : 'Everyone due an account has one.' };
    },

    async request({ ticket_id, person, reason }) {
      await hr.refresh?.();
      const p = hr.getPerson(person);
      const gaps = [!p.first_name && 'first name', !p.last_name && 'last name', !p.work_email && 'work email (or the company domain setting)', !p.department && 'department', !p.country && 'country'].filter(Boolean);
      if (gaps.length) throw new Error(`${p.name} (${p.key}) is missing ${gaps.join(', ')} in HR. Ask HR to add it there; the account is made from HR, never typed in by hand.`);
      if (!['hired', 'active'].includes(p.status)) throw new Error(`${p.name} is "${p.status}" in HR, so they don't get a new account.`);
      const there = await findUser({ upn: p.work_email, employeeId: p.key });
      if (there) throw new Error(`${p.name} already has an Entra account: ${there.userPrincipalName}${there.employeeId === p.key ? '' : ' (found by sign-in name; its employeeId is not set to the HR key)'}. Nothing to create.`);
      const open = (await sd.search({ limit: 500 })).find((t) => t.type === 'change' && t.meta?.change?.kind === 'hrsync' && t.meta.change.do?.employeeId === p.key && !t.meta.change.applied_at && t.meta.change.decision !== 'rejected');
      if (open) return { already_raised: true, change: open.id, decision: open.meta.change.decision || 'waiting for senior IT' };
      let manager = null;
      if (p.manager_email) { const m = await findUser({ upn: p.manager_email }); manager = m ? { id: m.id, upn: m.userPrincipalName } : { id: null, upn: p.manager_email, note: 'not in Entra yet, so no manager is set' }; }
      const nick = p.work_email.split('@')[0].replace(/[^A-Za-z0-9.-]/g, '').slice(0, 64);
      const what = {
        action: 'create_user', hr_key: p.key, hr: hr.mode,
        userPrincipalName: p.work_email, displayName: p.name, givenName: p.first_name, surname: p.last_name, mailNickname: nick,
        department: p.department, jobTitle: p.job_title || null, employeeId: p.key, employeeHireDate: p.start_date ? `${p.start_date}T00:00:00Z` : null,
        usageLocation: p.country, country: p.country_name || p.country, manager_id: manager?.id || null, manager: manager?.upn || null,
      };
      const c = await raiseChange({
        ticket: ticket_id, risk: 'medium', by: 'people-tech', bind: { kind: 'hrsync', do: what },
        summary: `Create the Entra account ${what.userPrincipalName} for ${p.name} (${p.key})`,
        lines: [
          'THIS IS REAL: it creates an account in your Microsoft Entra, not in the simulation.',
          `Change: create the Microsoft Entra account for ${p.name}, from their record in ${hr.provider === 'bamboohr' ? 'BambooHR' : 'HR'} (${p.key}).`,
          `Sign-in name: ${what.userPrincipalName}`,
          `Name: ${what.givenName} ${what.surname}. Department: ${what.department}. Job title: ${what.jobTitle || 'none'}. Location: ${what.usageLocation}. Start: ${p.start_date || 'not set'}.`,
          `Manager: ${manager ? (manager.id ? manager.upn : `${manager.upn} (${manager.note})`) : 'none in HR'}`,
          'Password: a random one nobody sees. A person sets the first password in Entra (Users > Reset password) and gives it to the starter on day one.',
          'Not part of this change: licences, groups, admin roles. The onboarding workflow adds the mapped groups.',
          `Reason: ${reason}`,
          'Rollback: a person blocks sign-in and deletes the account in Entra.',
        ],
      });
      return { change: c.id, would_create: what, next: `Waiting for senior IT. You are woken when they decide; then run hrsync_apply with ${c.id}.` };
    },

    async apply({ change_id }) {
      const t = await sd.getTicket(change_id), c = t.meta?.change;
      if (t.type !== 'change' || c?.kind !== 'hrsync') throw new Error(`${change_id} isn't an HR sync change. Raise one with hrsync_request_account.`);
      if (c.decision !== 'approved') throw new Error(c.decision === 'rejected' ? `Senior IT rejected ${change_id}${c.reason ? `: ${c.reason}` : ''}.` : `Senior IT hasn't decided ${change_id} yet.`);
      if (c.applied_at) return { already_done: true, at: c.applied_at, result: c.result, user: c.user_upn };
      const d = c.do;
      let u = await findUser({ upn: d.userPrincipalName, employeeId: d.employeeId }), result; // run twice, or made by hand meanwhile: never a second one
      if (u) result = 'already existed, nothing created';
      else {
        const body = { accountEnabled: true, displayName: d.displayName, givenName: d.givenName, surname: d.surname, mailNickname: d.mailNickname, userPrincipalName: d.userPrincipalName,
          department: d.department, employeeId: d.employeeId, usageLocation: d.usageLocation, passwordProfile: { forceChangePasswordNextSignIn: true, password: throwawayPassword() },
          ...(d.jobTitle ? { jobTitle: d.jobTitle } : {}), ...(d.employeeHireDate ? { employeeHireDate: d.employeeHireDate } : {}), ...(d.country ? { country: d.country } : {}) };
        u = await graph('POST', '/users', body);
        result = 'created';
      }
      let manager = 'none';
      if (d.manager_id && result === 'created') { const m = await graph('PUT', `/users/${u.id}/manager/$ref`, { '@odata.id': `https://graph.microsoft.com/v1.0/users/${d.manager_id}` }, [400, 404]); manager = m?.failed ? `not set (${m.failed})` : d.manager; }
      await sd.updateTicket(change_id, { meta: { change: { ...c, applied_at: new Date().toISOString(), result, user_id: u.id, user_upn: u.userPrincipalName || d.userPrincipalName, manager } } });
      const said = `${d.displayName}: Entra account ${d.userPrincipalName} ${result}.${result === 'created' ? ' A person now sets the first password (Entra > Users > Reset password) and gives it to the starter.' : ''}`;
      await finish(change_id, said);
      if (c.related_ticket) await sd.addComment(c.related_ticket, { body: `${said} Approved by ${c.decided_by} on ${change_id}.`, visibility: 'internal', author: 'people-tech' });
      return { done: true, real: true, result, user: d.userPrincipalName, user_id: u.id, employeeId: d.employeeId, manager };
    },
  };
}
