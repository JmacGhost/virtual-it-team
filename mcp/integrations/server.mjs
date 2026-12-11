#!/usr/bin/env node
// Onboarding integrations MCP server: HR source of truth, Firstbase, and identity + email
// (Microsoft 365, Okta + Google Workspace, or Okta + Microsoft 365, chosen by VIT_IDENTITY_PROVIDER).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createHr, createFirstbase, createIdentity } from './lib.mjs';
import { createHrSync } from '../microsoft/hrsync.mjs';
import { createAccess } from './access.mjs';
import { createApps } from './apps.mjs';
import { createEntra } from '../microsoft/entra.mjs';
import { createAssets } from './assets.mjs';
import { createEndpoints, openEndpointProject } from './endpoints.mjs';
import { createSso } from './sso.mjs';
import { createNaming, auditNames } from './naming.mjs';
import { createLocalBackend } from '../servicedesk/backends/local.mjs';
import { createJiraBackend } from '../servicedesk/backends/jira.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const env = process.env;
const opts = { env, dataDir: env.SERVICEDESK_DATA_DIR || path.join(root, 'data'), configDir: env.VIT_CONFIG_DIR || path.join(root, 'config') };
const hr = createHr(opts);
const fb = createFirstbase(opts);
const idp = createIdentity({ ...opts, hrLookup: (e) => hr.getPerson(e) });
const IDP = idp.provider === 'okta' ? 'Okta' : 'Microsoft 365';
const sdDirs = { dataDir: opts.dataDir, kbDir: env.SERVICEDESK_KB_DIR || path.join(root, 'kb') };
const sd = env.SERVICEDESK_BACKEND === 'jira' ? createJiraBackend(env, sdDirs) : createLocalBackend(sdDirs);
// The Microsoft MCP server (Settings > Tools) works on the real Entra while everything else is simulated. When it's on,
// an approved app's group is created there, and people who exist there are really added. Others stay simulated.
const entra = createEntra({ env });
const msOn = () => { try { return entra.configured && idp.provider !== 'okta' && env.M365_MODE !== 'live' && !!JSON.parse(fs.readFileSync(path.join(opts.configDir, 'extra-mcp-servers.json'), 'utf8')).servers?.microsoft?.enabled; } catch { return false; } };
const accessIdp = Object.create(idp, { addToGroup: { value: async (email, group) => {
  if (msOn() && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(group.id || '')) {
    const u = await entra.findUser(email);
    if (u) return { group: group.name, result: `${await entra.addMember(group.id, u.id)} in Microsoft Entra` };
  }
  return idp.addToGroup(email, group);
} } });
const access = createAccess({ configDir: opts.configDir, dataDir: opts.dataDir, sd, idp: accessIdp, hr });
const apps = createApps({ ...opts, sd, hr });
const hrSync = createHrSync({ env, configDir: opts.configDir, hr, sd, raiseChange: apps.raiseChange, finish: apps.finish });
const assets = createAssets({ env, dataDir: opts.dataDir, hr, firstbase: fb });
const endpoints = createEndpoints(opts);
const sso = createSso({ ...opts, sd, idp, apps });

const ok = (d) => ({ content: [{ type: 'text', text: JSON.stringify(d, null, 2) }] });
// BambooHR (when it's the HR source of truth) is read again at most once a minute, before any tool runs.
// If it can't be reached, the tools carry on with the last copy and integrations_status says why.
let hrError = null;
const freshHr = async () => { try { await hr.refresh?.(); hrError = null; } catch (e) { hrError = e.message; } };
const wrap = (fn) => async (a) => { try { await freshHr(); return ok(await fn(a)); } catch (e) { return { isError: true, content: [{ type: 'text', text: String(e.message || e) }] }; } };
const server = new McpServer({ name: 'integrations', version: '0.1.0' });
const reg = (name, description, inputSchema, fn) => server.registerTool(name, { description, inputSchema }, wrap(fn));

reg('integrations_status', 'Show which connectors are live and which are in safe mock mode.', {}, () => ({ hr: hr.mode, ...(hr.status ? { hr_detail: hr.status() } : {}), ...(hrError ? { hr_error: hrError } : {}), firstbase: fb.mode, identity_provider: idp.provider, identity: idp.mode, hr_sync_to_entra: hrSync.configured ? 'keys set (real Entra)' : `not set up (${hrSync.missing.join(', ')})` }));

// HR -> Microsoft Entra accounts (its own Entra app, keys HRSYNC_*). Real, not simulated; every account is a change request.
reg('hrsync_status', 'Is the HR-to-Entra account sync connected, and what is its Entra app allowed to do? Run this first if anything fails.', {}, () => hrSync.status());
reg('hrsync_check', 'Compare HR with the real Microsoft Entra: who is active, or starts within the lead time in config/hr-idp-sync.json, and has no Entra account yet. Read-only.', {}, () => hrSync.check());
reg('hrsync_request_account', 'Ask senior IT to approve creating one Entra account from the HR record (name, sign-in name, department, title, location, start date, manager all come from HR). Checks it is possible first. Nothing is created until they approve and you run hrsync_apply.', {
  ticket_id: z.string(), person: z.string().describe('HR key (BHR-123), work email or full name'), reason: z.string(),
}, (a) => hrSync.request(a));
reg('hrsync_apply', 'Create the Entra account senior IT approved, exactly as written on the change request. Refuses anything not approved. Safe to run twice.', { change_id: z.string() }, (a) => hrSync.apply(a));

// HR source of truth (virtual HR until a real HR system is connected)
reg('hr_add_new_starter', 'Add a new starter to the HR source of truth (this is what HR would do). Emails are generated if not given. start_date is YYYY-MM-DD.', {
  name: z.string(), department: z.string(), start_date: z.string(), job_title: z.string().optional(), manager_email: z.string().optional(),
  country: z.string().optional(), personal_email: z.string().optional(), work_email: z.string().optional(),
}, (a) => hr.addNewStarter(a));
reg('hr_mark_leaving', 'Record in the HR source of truth that someone is leaving (this is what HR would do). last_day is YYYY-MM-DD.', { person: z.string().describe('HR key, work email or full name'), last_day: z.string(), reason: z.string().optional() }, ({ person, ...r }) => hr.markLeaving(person, r));
reg('hr_list_new_hires', 'List new starters (status hired) from the HR source of truth, optionally by start date range (YYYY-MM-DD).', { from: z.string().optional(), to: z.string().optional() }, (a) => hr.listNewHires(a));
reg('hr_list_leavers', 'List people HR has marked as leaving.', {}, () => hr.listLeavers());
reg('hr_list_people', 'List everyone in HR with only the fields the identity provider needs (key, name, work email, department, title, manager, country, dates, status). Optional status filter.', { status: z.enum(['hired', 'active', 'leaving', 'left']).optional() }, ({ status }) => hr.listPeople({ status }));
reg('hr_get_new_hire', 'Get one person from the HR source of truth by key.', { key: z.string() }, ({ key }) => hr.getPerson(key));
reg('hr_get_person', 'Find a person in the HR source of truth by HR key, work email or full name.', { person: z.string() }, ({ person }) => hr.getPerson(person));
reg('hr_set_status', 'Update the HR status at the end of a workflow: "active" after onboarding, "left" after offboarding.', { person: z.string(), status: z.enum(['active', 'left']) }, ({ person, status }) => (status === 'active' ? hr.markStarted(person) : hr.markLeft(person)));

// Firstbase
reg('firstbase_package_for', 'Pick the Firstbase equipment package for a department and country (from config/firstbase-packages.json).', { department: z.string(), country: z.string() }, (a) => fb.packageFor(a));
reg('firstbase_list_packages', 'List Firstbase equipment packages.', {}, () => fb.listPackages());
reg('firstbase_create_person', 'Register a new starter in Firstbase with an equipment package, using their HR record. Does nothing if they already exist.', { hr_key: z.string(), package_id: z.string() }, async ({ hr_key, package_id }) => fb.createPerson(hr.getPerson(hr_key), package_id));
reg('firstbase_offboard_person', 'Start Firstbase offboarding for a leaver: Firstbase sends them a return kit for their equipment.', { person_id: z.string() }, ({ person_id }) => fb.offboardPerson(person_id));
reg('firstbase_get_returns', "Get the status of a leaver's equipment return.", { person_id: z.string() }, ({ person_id }) => fb.getReturns(person_id));
reg('firstbase_find_person', 'Find a Firstbase person by email.', { email: z.string() }, ({ email }) => fb.findPerson(email));
reg('firstbase_get_orders', "Get a person's Firstbase orders: status, items, tracking and expected delivery.", { person_id: z.string() }, ({ person_id }) => fb.getOrders(person_id));

// Identity provider: Microsoft 365 (Entra ID + Intune) or Okta (+ Google Workspace)
reg('identity_find_user', `Look up a ${IDP} account by work email. Returns null if it does not exist yet.`, { email: z.string() }, ({ email }) => idp.findUser(email));
reg('identity_add_to_role_groups', `Add a user to the ${IDP} groups approved for their department (the group mapping file only). Cannot add any other group.`, { email: z.string(), department: z.string() }, ({ email, department }) => idp.addToRoleGroups(email, department));
reg('identity_remove_from_role_groups', `Remove a leaver from the ${IDP} groups in the department mapping.`, { email: z.string(), department: z.string() }, ({ email, department }) => idp.removeFromRoleGroups(email, department));
reg('identity_disable_account', `Block a leaver's ${IDP} account and sign them out everywhere. In live mode this needs the allow-lock setting, otherwise a human does it.`, { email: z.string() }, ({ email }) => idp.disableAccount(email));
reg('identity_lock_leaver', `Lock a leaver out of everything in one go (${IDP}): block sign-in, sign out every session, remove their mapped groups (shared data access) and lock their managed devices. In live mode this needs the allow-lock setting, otherwise a human does it.`, { email: z.string(), department: z.string() }, ({ email, department }) => idp.lockLeaver(email, department));
// Endpoint management (read-only)
reg('endpoint_inventory', 'Read the managed devices, configuration profiles, compliance policies and certificates from Intune and/or Jamf Pro (or the simulated fleet). Each item says which tool manages it.', {}, () => endpoints.inventory());
reg('endpoint_review', 'Review endpoint management: configurations nobody uses, devices not checking in, out-of-date settings and OS versions, Apple devices missing security fixes (MacAdmins SOFA), unencrypted devices, expiring certificates. Read-only.', {}, () => endpoints.review());
reg('endpoint_updates', 'The weekly update digest: Apple OS releases and actively exploited fixes (SOFA), plus recent posts from Microsoft (Intune, Windows, Message Center), Jamf, Okta, Kandji and MacAdmins feeds (config/update-feeds.json). Read-only.', { days: z.number().int().min(1).max(31).default(7) }, ({ days }) => endpoints.updates({ days }));
reg('endpoint_open_project', 'Run the review and put the findings on one project ticket with a checklist (a subtask per item) for a person to work. Re-running only adds new items. skip_keys leaves out findings you judged not worth doing. extra_items adds things to do that you found in the update feeds (each with a short key, e.g. the post or release, a title, the detail with its link, and the action).', {
  skip_keys: z.array(z.string()).default([]), owner: z.string().default('it-admin'),
  extra_items: z.array(z.object({ key: z.string(), title: z.string(), detail: z.string(), action: z.string(), area: z.string().default('Vendor update') })).default([]),
}, async ({ skip_keys, owner, extra_items }) => {
  const r = await endpoints.review();
  const extra = extra_items.map((x) => ({ ...x, key: `news:${x.key}` }));
  return { review: { source: r.source, counts: r.counts }, ...(await openEndpointProject(sd, { findings: [...r.findings.filter((f) => !skip_keys.includes(f.key)), ...extra], owner })) };
});
reg('integrations_endpoint_mode', 'Show whether endpoint data is live (Intune and/or Jamf Pro) or simulated.', {}, () => ({ endpoints: endpoints.mode }));

// IT asset register
reg('assets_list', 'List assets in the register, optionally for one person (email, HR key or name) or one status. Shows age and whether a refresh is due.', { person: z.string().optional(), status: z.string().optional() }, (a) => assets.list(a));
reg('assets_review', 'Housekeeping report: devices due a refresh (3+ years), broken, missing details, still held by leavers, and spares.', {}, () => assets.review());
reg('assets_update', 'Update an asset (assigned_to, status, notes, serial, purchase_date, model, type). Never deletes. Link the ticket.', { asset_id: z.string(), changes: z.record(z.any()), ticket_id: z.string().optional() }, (a) => assets.update(a));
reg('assets_add', 'Add a device to the register.', { type: z.string(), model: z.string(), serial: z.string().optional(), assigned_to: z.string().optional(), purchase_date: z.string().optional() }, (a) => assets.add(a));
reg('assets_request_replacement', 'Replace a broken, lost or out-of-date (3+ years) device. In simulation it places a Firstbase replacement order; with real Firstbase it stops for a human to approve the cost.', { asset_id: z.string(), reason: z.enum(['broken', 'lost', 'refresh']), ticket_id: z.string().optional() }, (a) => assets.requestReplacement(a));

// Access requests (apps and groups), approved by the requester's manager
reg('access_list_requestable', 'List the apps and groups people can request, and who approves each.', {}, () => access.listRequestable());
reg('access_request_approval', "Start an access request on a ticket: checks the item is requestable, finds the approver (the app's owner, the requester's manager in HR, or a named person) and asks them. The approver is messaged automatically.", { ticket_id: z.string(), requester: z.string().describe('Requester work email or HR key'), access: z.string().describe('Exact name from access_list_requestable') }, (a) => access.requestApproval(a));
reg('access_approval_status', "Check the approver's answer on an access-request ticket: pending, approved, rejected or granted.", { ticket_id: z.string() }, (a) => access.approvalStatus(a));
reg('access_grant', `Grant the requested access in ${IDP} once the approver has replied approve on the ticket. Refuses anything not approved.`, { ticket_id: z.string() }, (a) => access.grant(a));
reg('access_record_rejection', 'Record that the approver rejected the request.', { ticket_id: z.string() }, (a) => access.reject(a));

// People who asked before the app was live: ask its owner about each. Safe to run again for any that had a problem.
const resumeRequests = (app) => apps.resumeWaiting(app, async (t, a) => {
  const ap = await access.requestApproval({ ticket_id: t.id, requester: String(t.requester).replace(/^user:/, ''), access: a.name });
  await sd.addComment(t.id, { author: 'help-desk-access-manager', visibility: 'public', body: `Good news: ${a.name} is set up. I've asked ${ap.approver === a.owner ? `${a.owner_name}, who owns it,` : ap.approver} to approve your access, and I'll tell you as soon as they answer.` });
  return { approver: ap.approver, told_requester: true };
});
// New apps: proposed with a named owner, approved by senior IT, then owned (app register)
reg('app_propose', "Someone needs an app the company doesn't have, or an app already in use needs an access group. Proposes it to senior IT together with a named owner, as one change request. The owner must be active in HR and not the requester: normally the head of the team that will use it. If the app is already being set up, adds the ticket to its waiting list.", {
  ticket_id: z.string(), app_name: z.string().describe("The vendor's name, e.g. Figma"), owner: z.string().describe("Owner's work email, checked against HR"), description: z.string().describe('What the app is for, one line'), reason: z.string().describe('Who needs it and why'),
  setup: z.enum(['sso', 'group']).default('sso').describe('sso: a new app, set up and tested first. group: the company already uses the app and only needs an access group people can request'),
  for_requester: z.boolean().default(true).describe('false when the requester only wants the app or group set up and did not ask for access themselves (for example a senior IT task)'),
  cost: z.string().optional().describe('Only if known'), data: z.string().optional().describe('What company data would be in it'), risk: z.enum(['low', 'medium', 'high']).default('medium'),
}, (a) => apps.propose(a));
reg('app_create_group', `For an app proposed with setup "group": create its access group in ${IDP}, put the app on the request list, hand it to its owner, and ask the owner about every request that was waiting. Refuses unless senior IT approved it. Adds nobody.`, { app_name: z.string() }, async (a) => {
  const done = await apps.createGroup(a, async (name, description) => {
    if (!msOn()) return sso.makeGroup(name, description);
    return ((await entra.findGroup(name)) || (await entra.createGroup({ name, description }))).id;
  });
  return { ...done, simulated: !msOn() && /^simulated/.test(sso.mode), waiting_requests: await resumeRequests(a.app_name) };
});
reg('app_register', 'The app register: each app, its owner, every approval, who has access and who approved them, and which tickets are waiting.', {}, () => apps.view());
reg('app_request_owner_change', 'Ask senior IT to approve a new owner for an app (the owner is leaving, moved team or asked to hand it over).', { ticket_id: z.string(), app_name: z.string(), new_owner: z.string(), reason: z.string() }, (a) => apps.requestOwnerChange(a));
reg('app_apply_owner_change', 'Move an app to its new owner. Refuses unless senior IT approved that person.', { app_name: z.string() }, (a) => apps.applyOwnerChange(a, (app, email) => sso.setOwner(app.name, email)));

// SSO app setup: staged behind a test user, released only after the owner's test and senior IT's approval
reg('sso_stage_app', `Set up single sign-on for an app in ${IDP} from its admin guide, test first: the app is created hidden as <co>-<app>-test and assigned ONLY to the test group <co>-app-<app>-test-users with a test user for the app's owner, who is asked to test it on their own ticket. Refuses unless senior IT approved the app and owner (app_propose). Release groups must follow the naming rules (default <co>-app-<app>-users). Opens a project ticket with check-and-pass subtasks and the values to paste into the app. Nobody else gets it until the test passes AND senior IT approves the release.`, {
  ticket_id: z.string(), app_name: z.string(), protocol: z.enum(['saml', 'oidc']),
  saml: z.object({ acs_url: z.string(), entity_id: z.string(), nameid_format: z.string().optional(), relay_state: z.string().optional(), logout_url: z.string().optional(), attributes: z.array(z.object({ name: z.string(), value: z.string().describe('e.g. user.email, user.firstName') })).default([]) }).optional(),
  oidc: z.object({ redirect_uris: z.array(z.string()), logout_uris: z.array(z.string()).optional(), login_url: z.string().optional() }).optional(),
  guide_url: z.string().optional(), release_groups: z.array(z.string()).default([]).describe('Groups that should get the app once released'), notes: z.string().optional(),
}, (a) => sso.stage(a));
// Naming rules for apps and groups (VIT_NAME_PREFIX): lowercase with hyphens
reg('naming_rules', 'The naming rules for apps and groups in the identity provider, and the right names for one app and/or team.', { app: z.string().optional(), team: z.string().optional() }, ({ app, team }) => {
  const n = createNaming(env, opts.configDir);
  return { prefix: n.prefix, rules: n.rules, ...(app ? { app: n.app(app), test_app: n.testApp(app), users_group: n.appGroup(app, 'users'), admins_group: n.appGroup(app, 'admins'), test_group: n.testGroup(app) } : {}), ...(team ? { department_group: n.deptGroup(team) } : {}), everyone_group: n.allStaff() };
});
reg('naming_check', 'Check app or group names against the naming rules. Returns which follow them and, for the rest, what they should be called.', { names: z.array(z.string()).min(1), kind: z.enum(['app', 'group', 'app_group', 'dept_group']).optional() }, ({ names, kind }) => {
  const n = createNaming(env, opts.configDir); return names.map((x) => n.check(x, kind));
});
reg('naming_audit', 'Find existing app and group names that break the naming rules: group mappings, requestable access, SSO apps, plus any names you pass (e.g. read from the identity provider). Read-only; renames go to senior IT as one change request.', { names: z.array(z.string()).default([]) }, ({ names }) => auditNames({ env, configDir: opts.configDir, dataDir: opts.dataDir, names }));
reg('sso_status', 'Show a staged or released SSO app: values, test group, test user, project ticket.', { app: z.string() }, (a) => sso.status(a));
reg('sso_list', 'List SSO apps set up by the team and their status.', {}, () => sso.list());
reg('sso_release_status', 'Where a staged SSO app is: test pending/passed/failed, then the senior IT release change (not raised, waiting, approved, rejected), and what to do next.', { app: z.string() }, (a) => sso.releaseStatus(a));
reg('sso_request_release', "Once the owner's test passed: ask senior IT to approve the release, as one change request. Use this, not servicedesk_change_request: only this one counts.", { app: z.string() }, (a) => sso.requestRelease(a));
reg('sso_release', `Release a tested app in ${IDP}: rename it <co>-<app>, create and assign its group, disable the test user, hand it to its owner, make it requestable, and ask the owner about every request that was waiting. Refuses unless the test passed AND senior IT approved the release.`, { app: z.string() }, async ({ app }) => {
  const done = await sso.release({ app });
  return { ...done, waiting_requests: await resumeRequests(app) };
});
reg('integrations_sso_mode', 'Show whether SSO setup is live or simulated, and whether live changes are switched on.', {}, () => ({ sso: sso.mode }));

reg(
  'send_template_email',
  `Send an approved email template (from ${idp.email === 'google' ? 'Gmail' : 'Outlook'}) to a starter, leaver or their manager. The address comes from their HR record, never from free text.`,
  {
    template: z.enum(['device-choice', 'device-shipped', 'welcome-ready', 'leaver-equipment-return', 'leaver-manager-complete']),
    hr_key: z.string(),
    to: z.enum(['personal_email', 'work_email', 'manager_email']).default('personal_email'),
    vars: z.record(z.any()).default({}),
    ticket_id: z.string().optional(),
  },
  async ({ template, hr_key, to, vars, ticket_id }) => {
    const h = hr.getPerson(hr_key);
    const address = h[to];
    if (!address) throw new Error(`New starter has no ${to} in HR`);
    const first_name = h.first_name || h.name.split(' ')[0];
    return idp.sendTemplateEmail({ template, to: address, ticketId: ticket_id, vars: { first_name, name: h.name, start_date: h.start_date, last_day: h.last_day, work_email: h.work_email, portal_url: fb.portalUrl, ...vars } });
  }
);

await server.connect(new StdioServerTransport());
