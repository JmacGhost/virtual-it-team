// SSO app setup (SAML or OIDC) in Okta or Microsoft Entra, staged behind a test user.
// The Access Manager reads the app's admin guide, then:
//   1. creates the test app <co>-<app>-test in the identity provider, hidden, assigned ONLY to <co>-app-<app>-test-users,
//   2. creates a test user in that group (<co>-<app>-test@<domain>) for the person who asked,
//   3. opens a project ticket with check-and-pass subtasks, including the values to paste into the app's admin page,
//   4. test first: the requester (or VIT_SSO_RELEASE_APPROVER) signs in and replies "test passed" on the ticket,
//   5. then the release goes to senior IT as a change request; only once they approve is the app renamed <co>-<app>,
//      given to its real groups (<co>-app-<app>-users, ...), and the test user disabled (never deleted).
// With the app register (mcp/integrations/apps.mjs, always on in the integrations server) the app also has a named owner:
// senior IT approves the app and owner before step 1, the owner is the tester, and after the release the owner approves access.
// Names follow mcp/integrations/naming.mjs (VIT_NAME_PREFIX).
// Guardrails live here: live changes need VIT_ALLOW_SSO_SETUP=true; secrets (client secrets, temporary passwords)
// are never put in tickets, only in data/secrets/ on the IT machine (npm run sso-secret <app>).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readJson, writeJson, now } from './lib.mjs';
import { decide } from './access.mjs';
import { createNaming } from './naming.mjs';

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const tempPassword = () => `${crypto.randomBytes(9).toString('base64').replace(/[+/=]/g, '')}!a7`;

export function createSso({ env = {}, dataDir, configDir, sd, idp, apps = null, fetchImpl = fetch }) {
  const provider = String(env.VIT_IDENTITY_PROVIDER || '').toLowerCase().startsWith('okta') ? 'okta' : 'microsoft';
  const live = provider === 'okta' ? !!(env.OKTA_MODE === 'live' && env.OKTA_ORG_URL && env.OKTA_API_TOKEN) : !!(env.M365_MODE === 'live' && env.AZURE_TENANT_ID && env.AZURE_CLIENT_ID && env.AZURE_CLIENT_SECRET);
  const allowed = env.VIT_ALLOW_SSO_SETUP === 'true';
  const domain = env.VIT_COMPANY_DOMAIN || 'contoso.com';
  const naming = createNaming(env, configDir);
  const stateFile = path.join(dataDir, 'sso-apps.json');
  const secretsDir = path.join(dataDir, 'secrets');
  const state = () => readJson(stateFile, { apps: {} });
  const save = (s) => writeJson(stateFile, s);
  const keepSecret = (key, data) => { fs.mkdirSync(secretsDir, { recursive: true, mode: 0o700 }); const f = path.join(secretsDir, `sso-${key}.json`); fs.writeFileSync(f, JSON.stringify({ ...readJson(f, {}), ...data, saved_at: now() }, null, 2), { mode: 0o600 }); return path.relative(process.cwd(), f); };

  // ---- Okta ----
  async function okta(method, p, body) {
    const r = await fetchImpl(`${env.OKTA_ORG_URL.replace(/\/$/, '')}/api/v1${p}`, { method, headers: { authorization: `SSWS ${env.OKTA_API_TOKEN}`, accept: 'application/json', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 204) return null;
    const t = await r.text(); if (!r.ok) throw new Error(`Okta ${method} ${p} -> ${r.status}: ${t.slice(0, 300)}`);
    return t ? JSON.parse(t) : null;
  }
  // ---- Microsoft Graph ----
  let token = null;
  async function graph(method, p, body) {
    if (!token || token.exp < Date.now() + 60000) {
      const r = await fetchImpl(`https://login.microsoftonline.com/${env.AZURE_TENANT_ID}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: env.AZURE_CLIENT_ID, client_secret: env.AZURE_CLIENT_SECRET, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }) });
      const j = await r.json(); if (!r.ok) throw new Error(`Microsoft sign-in failed: ${j.error_description || r.status}`);
      token = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
    }
    const r = await fetchImpl(`https://graph.microsoft.com/v1.0${p}`, { method, headers: { authorization: `Bearer ${token.value}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 202 || r.status === 204) return null;
    const t = await r.text(); if (!r.ok) throw new Error(`Graph ${method} ${p} -> ${r.status}: ${t.slice(0, 300)}`);
    return t ? JSON.parse(t) : null;
  }

  const already = (e) => { if (!/already exist/i.test(e.message)) throw e; }; // a release that is run again carries on

  // ---- provider operations (live) ----
  const ops = {
    okta: {
      async createApp(a) {
        const label = a.label || a.app_name;
        const body = a.protocol === 'saml'
          ? { label, signOnMode: 'SAML_2_0', visibility: { hide: { iOS: true, web: true } }, settings: { signOn: { ssoAcsUrl: a.saml.acs_url, recipient: a.saml.acs_url, destination: a.saml.acs_url, audience: a.saml.entity_id, defaultRelayState: a.saml.relay_state || '', subjectNameIdTemplate: '${user.userName}', subjectNameIdFormat: a.saml.nameid_format || 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress', responseSigned: true, assertionSigned: true, signatureAlgorithm: 'RSA_SHA256', digestAlgorithm: 'SHA256', honorForceAuthn: true, authnContextClassRef: 'urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport', attributeStatements: (a.saml.attributes || []).map((x) => ({ type: 'EXPRESSION', name: x.name, namespace: 'urn:oasis:names:tc:SAML:2.0:attrname-format:unspecified', values: [x.value] })) } } }
          : { name: 'oidc_client', label, signOnMode: 'OPENID_CONNECT', visibility: { hide: { iOS: true, web: true } }, credentials: { oauthClient: { token_endpoint_auth_method: 'client_secret_basic' } }, settings: { oauthClient: { redirect_uris: a.oidc.redirect_uris, post_logout_redirect_uris: a.oidc.logout_uris || [], initiate_login_uri: a.oidc.login_url || undefined, response_types: ['code'], grant_types: ['authorization_code', 'refresh_token'], application_type: 'web', consent_method: 'TRUSTED' } } };
        const app = await okta('POST', '/apps', body);
        const org = env.OKTA_ORG_URL.replace(/\/$/, '');
        const values = a.protocol === 'saml'
          ? { idp_metadata_url: `${org}/app/${app.id}/sso/saml/metadata`, note: 'Paste the metadata URL into the app, or open it to copy the SSO URL, issuer and signing certificate.' }
          : { issuer: org, client_id: app.credentials?.oauthClient?.client_id, discovery_url: `${org}/.well-known/openid-configuration` };
        const secret = app.credentials?.oauthClient?.client_secret;
        return { id: app.id, values, secret: secret ? { client_secret: secret } : null, admin_link: `${org.replace('.okta.com', '-admin.okta.com')}/admin/app/${app.name}/instance/${app.id}` };
      },
      async createGroup(name, description) { return (await okta('POST', '/groups', { profile: { name, description } })).id; },
      async findGroup(name) { const g = (await okta('GET', `/groups?q=${encodeURIComponent(name)}&limit=20`)) || []; return g.find((x) => x.profile?.name?.toLowerCase() === name.toLowerCase())?.id || null; },
      async assignGroup(appId, groupId) { await okta('PUT', `/apps/${appId}/groups/${groupId}`, {}); },
      async createTestUser({ login, first, last, notify }) {
        // Okta emails the activation link to the person who asked for the app, not to a made-up mailbox.
        const u = await okta('POST', '/users?activate=true', { profile: { firstName: first, lastName: last, email: notify, login } });
        return { id: u.id, login, how_to_sign_in: `Okta has emailed an activation link to ${notify}. Set a password and MFA, then open the app from the test user's dashboard.` };
      },
      async addToGroup(groupId, userId) { await okta('PUT', `/groups/${groupId}/users/${userId}`); },
      async disableUser(userId) { await okta('POST', `/users/${userId}/lifecycle/suspend`); },
      async setOwner() { return 'kept in the app register (Okta has no app owner without Identity Governance)'; },
      async renameApp(appId, label) { const cur = await okta('GET', `/apps/${appId}`); await okta('PUT', `/apps/${appId}`, { ...cur, label }); },
    },
    microsoft: {
      async createApp(a) {
        const made = await graph('POST', '/applicationTemplates/8adf8e6e-67b2-4cf2-a259-e3dc5476c621/instantiate', { displayName: a.label || a.app_name });
        const appObj = made.application, sp = made.servicePrincipal;
        await graph('PATCH', `/servicePrincipals/${sp.id}`, { appRoleAssignmentRequired: true, tags: ['HideApp', 'WindowsAzureActiveDirectoryCustomSingleSignOnApplication', 'WindowsAzureActiveDirectoryIntegratedApp'], ...(a.protocol === 'saml' ? { preferredSingleSignOnMode: 'saml' } : {}) });
        let secret = null, values;
        if (a.protocol === 'saml') {
          await graph('PATCH', `/applications/${appObj.id}`, { identifierUris: [a.saml.entity_id], web: { redirectUris: [a.saml.acs_url], ...(a.saml.logout_url ? { logoutUrl: a.saml.logout_url } : {}) } });
          await graph('POST', `/servicePrincipals/${sp.id}/addTokenSigningCertificate`, { displayName: `CN=${a.app_name} SSO`, endDateTime: new Date(Date.now() + 3 * 365 * 864e5).toISOString() });
          values = { idp_metadata_url: `https://login.microsoftonline.com/${env.AZURE_TENANT_ID}/federationmetadata/2007-06/federationmetadata.xml?appid=${appObj.appId}`, login_url: `https://login.microsoftonline.com/${env.AZURE_TENANT_ID}/saml2`, entra_identifier: `https://sts.windows.net/${env.AZURE_TENANT_ID}/`, note: 'Custom attribute claims (beyond name and email) are added by a person in Entra > Enterprise apps > Single sign-on.' };
        } else {
          await graph('PATCH', `/applications/${appObj.id}`, { web: { redirectUris: a.oidc.redirect_uris, ...(a.oidc.logout_uris?.[0] ? { logoutUrl: a.oidc.logout_uris[0] } : {}) } });
          const pw = await graph('POST', `/applications/${appObj.id}/addPassword`, { passwordCredential: { displayName: 'SSO', endDateTime: new Date(Date.now() + 365 * 864e5).toISOString() } });
          secret = { client_secret: pw.secretText };
          values = { issuer: `https://login.microsoftonline.com/${env.AZURE_TENANT_ID}/v2.0`, client_id: appObj.appId, discovery_url: `https://login.microsoftonline.com/${env.AZURE_TENANT_ID}/v2.0/.well-known/openid-configuration` };
        }
        return { id: sp.id, values, secret, admin_link: `https://entra.microsoft.com/#view/Microsoft_AAD_IAM/ManagedAppMenuBlade/~/Overview/objectId/${sp.id}/appId/${appObj.appId}` };
      },
      async createGroup(name, description) { return (await graph('POST', '/groups', { displayName: name, description, mailEnabled: false, mailNickname: slug(name).replace(/-/g, '') || 'ssotest', securityEnabled: true })).id; },
      async findGroup(name) { const r = await graph('GET', `/groups?$filter=displayName eq '${name.replace(/'/g, "''")}'&$select=id`); return r?.value?.[0]?.id || null; },
      async assignGroup(spId, groupId) { await graph('POST', `/servicePrincipals/${spId}/appRoleAssignedTo`, { principalId: groupId, resourceId: spId, appRoleId: '00000000-0000-0000-0000-000000000000' }).catch(already); },
      async setOwner(spId, email) { const u = await graph('GET', `/users/${encodeURIComponent(email)}?$select=id`); await graph('POST', `/servicePrincipals/${spId}/owners/$ref`, { '@odata.id': `https://graph.microsoft.com/v1.0/directoryObjects/${u.id}` }).catch(already); return 'set as owner in Entra'; },
      async createTestUser({ login, first, last }) {
        const password = tempPassword();
        const u = await graph('POST', '/users', { accountEnabled: true, displayName: `${first} ${last}`, givenName: first, surname: last, mailNickname: login.split('@')[0].replace(/[^a-z0-9]/gi, ''), userPrincipalName: login, usageLocation: 'GB', passwordProfile: { forceChangePasswordNextSignIn: true, password } });
        return { id: u.id, login, password, how_to_sign_in: `Sign in as ${login} in a private browser window with the temporary password (you'll be asked to change it).` };
      },
      async addToGroup(groupId, userId) { await graph('POST', `/groups/${groupId}/members/$ref`, { '@odata.id': `https://graph.microsoft.com/v1.0/directoryObjects/${userId}` }); },
      async disableUser(userId) { await graph('PATCH', `/users/${userId}`, { accountEnabled: false }); },
      async renameApp(spId, displayName) { const sp = await graph('GET', `/servicePrincipals/${spId}?$select=appId`); await graph('PATCH', `/applications(appId='${sp.appId}')`, { displayName }); await graph('PATCH', `/servicePrincipals/${spId}`, { displayName }); },
    },
  };
  // Simulated provider: records everything in data/sso-apps.json, same shape as live.
  const sim = {
    async createApp(a) { const id = `sim-app-${slug(a.app_name)}`; return { id, values: a.protocol === 'saml' ? { idp_metadata_url: `https://idp.example/app/${id}/sso/saml/metadata` } : { issuer: 'https://idp.example', client_id: `sim-client-${slug(a.app_name)}`, discovery_url: 'https://idp.example/.well-known/openid-configuration' }, secret: a.protocol === 'oidc' ? { client_secret: 'simulated-secret' } : null, admin_link: null }; },
    async createGroup(name) { return `sim-group-${slug(name)}`; },
    async findGroup(name) { return naming.check(name, 'app_group').ok ? null : `sim-group-${slug(name)}`; }, // app groups are made at release
    async assignGroup() {},
    async setOwner() { return 'set as owner (simulated)'; },
    async createTestUser({ login }) { return { id: `sim-user-${slug(login)}`, login, password: provider === 'microsoft' ? 'Simulated-Temp-1!' : undefined, how_to_sign_in: provider === 'okta' ? 'Simulated: Okta would email an activation link to you.' : 'Simulated: sign in with the temporary password from npm run sso-secret.' }; },
    async addToGroup() {},
    async disableUser() {},
    async renameApp() {},
  };
  const P = () => {
    if (!live) return sim;
    if (!allowed) throw new Error('Live SSO setup is off. A person can turn it on with VIT_ALLOW_SSO_SETUP=true in .env once they trust the flow; until then do it by hand using the checklist on the ticket.');
    return ops[provider];
  };

  // Step 1: the tester (the requester, or VIT_SSO_RELEASE_APPROVER) signs in with the test app and says it passed.
  function testVerdict(t, app) {
    const approver = (app.owner || env.VIT_SSO_RELEASE_APPROVER || app.requester || '').toLowerCase();
    const theirs = (t.comments || []).filter((c) => [`user:${approver}`, approver].includes(String(c.author).toLowerCase()) && c.at >= app.staged_at);
    for (const c of theirs.slice().reverse()) {
      if (/\b(fail(ed|s)?|(not|never|cannot|\w+n['’]?t) (pass|work)(ed|ing)?|error|broken)\b/i.test(c.body)) return { status: 'failed', by: approver, said: c.body };
      if (/test(ed|s)? (passed|ok|good|fine|works)|\bpass(ed|es)?\b|works|all good|approve release|go ahead/i.test(c.body)) return { status: 'passed', by: approver, said: c.body };
      const d = decide(c.body); if (d) return { status: d === 'approved' ? 'passed' : 'failed', by: approver, said: c.body };
    }
    return { status: 'pending', approver };
  }
  // Step 2: senior IT approves the release as a change request (servicedesk_change_request, related to the ticket or project).
  const releaseBind = (r) => ({ kind: 'app_release', app: r.key, groups: r.release_groups });
  async function releaseChange(app, change_id) {
    if (app.owner) return apps.decision(app.release_change, releaseBind(app)); // only its own release request counts
    const found = change_id ? [await sd.getTicket(change_id)] : (await sd.search({ limit: 200 })).filter((x) => x.type === 'change');
    for (const c0 of found.filter(Boolean)) {
      const c = c0.meta ? c0 : await sd.getTicket(c0.id);
      if (c.type !== 'change' || ![app.ticket, app.project].includes(c.meta?.change?.related_ticket)) continue;
      if (c.meta.change.decision === 'approved') return { status: 'approved', change: c.id, by: c.meta.change.decided_by };
      if (c.meta.change.decision === 'rejected') return { status: 'rejected', change: c.id, by: c.meta.change.decided_by, reason: c.meta.change.reason };
      return { status: 'waiting', change: c.id };
    }
    return { status: 'not_raised' };
  }
  // The register is what counts for approvals; if the identity provider refuses, a person sets it and the release carries on.
  async function ownerInIdp(appId, email) {
    try { return await P().setOwner(appId, email); } catch (e) { return `not set in the identity provider, a person needs to do it (${e.message.slice(0, 160)})`; }
  }
  async function verdicts(r) {
    const test = testVerdict(await sd.getTicket(r.ticket), r);
    const change = await releaseChange(r);
    const next = test.status !== 'passed'
      ? `Waiting for ${test.approver || test.by || 'the requester'} to test ${r.test_app || r.app} with the test user and reply "test passed" on ${r.ticket}.`
      : change.status === 'not_raised' && r.owner ? 'Test passed. Now run sso_request_release: it asks senior IT to approve the release.'
      : change.status === 'not_raised' ? `Test passed. Now raise the release with servicedesk_change_request (related_ticket ${r.ticket}) for senior IT: release ${r.prod_app || r.app} to ${(r.release_groups || []).join(', ') || 'its groups'}.`
      : change.status === 'waiting' ? `Test passed. Waiting for senior IT to decide change ${change.change}.`
      : change.status === 'rejected' ? `Senior IT rejected change ${change.change}${change.reason ? `: ${change.reason}` : ''}. Don't release.${r.owner ? ' Once what they raised is fixed, sso_request_release asks them again.' : ''}`
      : 'Ready: run sso_release.';
    return { test, change, next };
  }

  return {
    mode: live ? `live (${provider === 'okta' ? 'Okta' : 'Entra'})${allowed ? '' : ', changes off (VIT_ALLOW_SSO_SETUP)'}` : 'simulated',

    // Stage the app behind a test user and open the project checklist.
    async stage({ ticket_id, app_name, protocol, saml, oidc, guide_url, release_groups = [], notes = '' }) {
      const t = await sd.getTicket(ticket_id);
      const key = slug(app_name);
      // naming rules: test copy <co>-<app>-test, groups <co>-app-<app>-users|admins (or <co>-dept-<team>, <co>-all-staff)
      const prodApp = naming.app(app_name), testApp = naming.testApp(app_name);
      if (!release_groups.length) release_groups = [naming.appGroup(app_name, 'users')];
      const bad = release_groups.map((g) => naming.check(g, 'group')).filter((x) => !x.ok);
      if (bad.length) throw new Error(`These group names don't follow the naming rules: ${bad.map((b) => `"${b.name}" (use "${b.suggestion}")`).join(', ')}. Groups are ${naming.rules.app_groups}, ${naming.rules.department_groups} or ${naming.rules.everyone}. Use the right name, or raise a change request to create or rename the group first.`);
      const s = state();
      if (s.apps[key] && s.apps[key].status !== 'released') return { already_staged: true, ...s.apps[key] };
      if (protocol === 'saml' && !(saml?.acs_url && saml?.entity_id)) throw new Error('SAML needs acs_url and entity_id from the admin guide.');
      if (protocol === 'oidc' && !oidc?.redirect_uris?.length) throw new Error('OIDC needs redirect_uris from the admin guide.');
      const given = [saml?.acs_url, saml?.entity_id, ...(oidc?.redirect_uris || [])].filter(Boolean);
      if (live && given.some((x) => /[<>{}\[\]]|\b(your|example|placeholder)\b|tenant[-_]?id/i.test(x))) throw new Error(`These still have a placeholder in them: ${given.join(', ')}. Ask for the real values from the app's admin page.`);
      const governed = apps ? await apps.assertApproved(app_name) : null; // senior IT approved this app and this owner
      if (governed && !release_groups.includes(naming.appGroup(app_name, 'users'))) release_groups = [naming.appGroup(app_name, 'users'), ...release_groups];
      const p = P();
      const requester = governed ? governed.owner : String(t.requester || '').replace(/^user:/, '');
      const app = await p.createApp({ app_name, label: testApp, protocol, saml, oidc });
      // the owner gets their own ticket, so testing and the handover don't land in the requester's conversation
      const origin = ticket_id;
      if (governed) {
        const ot = await sd.createTicket({ summary: `Test ${app_name} before it goes live`, description: `${governed.owner_name} owns ${app_name} (senior IT approved it on ${governed.change}) and tests it before anyone else gets it. First asked for on ${origin}.`, requester: governed.owner, priority: 'P3', category: 'access', assignee: 'help-desk-access-manager', channel: 'portal' });
        ticket_id = ot.id;
        await sd.updateTicket(ot.id, { status: 'waiting_on_user', meta: { itil: 'service_request', app_test: key, chat: { provider: 'direct', channel: null, thread: null, delivered_at: now() } } });
        await new Promise((f) => setTimeout(f, 5)); // the message below must be later than delivered_at to be sent
      }
      const testGroupName = naming.testGroup(app_name);
      const testGroup = await p.createGroup(testGroupName, `Test users for ${app_name} SSO (staging). Created by the Virtual IT Team for ${ticket_id}.`);
      await p.assignGroup(app.id, testGroup);
      const login = naming.testUser(app_name, domain);
      const user = await p.createTestUser({ login, first: 'SSO Test', last: app_name.slice(0, 40), notify: requester });
      await p.addToGroup(testGroup, user.id);
      const secretFile = keepSecret(key, { app: app_name, ...(app.secret || {}), ...(user.password ? { test_user: login, temporary_password: user.password } : { test_user: login }) });
      const project = await sd.createTicket({ type: 'project', summary: `SSO setup: ${testApp} (test first, then senior IT approves the release as ${prodApp})`, description: `Single sign-on for ${app_name} (${protocol.toUpperCase()}) in ${provider === 'okta' ? 'Okta' : 'Microsoft Entra'}, from ${ticket_id}.\nAdmin guide: ${guide_url || 'not given'}\n\nTest first: the app is created as ${testApp}, hidden, and assigned ONLY to the test group ${testGroupName}. Once ${governed ? `${governed.owner_name}, who owns it,` : env.VIT_SSO_RELEASE_APPROVER || requester || 'the requester'} replies "test passed" on ${ticket_id}, the release goes to senior IT as a change request. Only after they approve is it renamed ${prodApp} and given to ${release_groups.join(', ')}.${notes ? `\n\n${notes}` : ''}`, requester: 'help-desk-access-manager', priority: 'P3', category: 'access', assignee: 'it-admin', meta: { kind: 'sso-setup', app: key } });
      const v = Object.entries(app.values).map(([k, x]) => `- ${k.replace(/_/g, ' ')}: ${x}`).join('\n');
      const steps = [
        ['Read the admin guide', `Guide: ${guide_url || 'not given'}. Confirm the protocol, the URLs and which user attributes the app needs.`, 'The values in the next step match the guide.'],
        [`App created in ${provider === 'okta' ? 'Okta' : 'Entra'} (hidden, test group only)`, `Done by the Access Manager.${app.admin_link ? ` Admin page: ${app.admin_link}` : ''}\n\nValues for the app's SSO settings page:\n${v}${app.secret ? '\n- client secret: saved on the IT machine; run `npm run sso-secret ' + key + '` (never paste it in a ticket)' : ''}`, 'The app exists, is hidden from dashboards and is assigned only to the test group.'],
        [`Enter the identity provider details in ${app_name}`, `In ${app_name}'s admin settings (see the guide), paste the values from the step above and turn on SSO. Keep a break-glass admin who can sign in without SSO until this is signed off.`, `${app_name} shows SSO as configured and a local admin can still sign in.`],
        ['Test user', `Test user ${login} is in ${testGroupName}. ${user.how_to_sign_in}${user.password ? ` Temporary password: run \`npm run sso-secret ${key}\`.` : ''} If the app needs the user to exist first (no just-in-time provisioning), create it there too.`, 'You can sign in as the test user.'],
        ['Test sign-in', `In a private window, sign in to ${app_name} as the test user, from the app (SP-initiated) and from the ${provider === 'okta' ? 'Okta' : 'My Apps'} dashboard (IdP-initiated) if the app supports it. Check name, email and any role attributes arrive correctly, and sign-out works.`, 'Both sign-in paths work and attributes are right. Write what you tested in a comment.'],
        ['Test passed', `Reply "test passed" on ${ticket_id} (or say what failed). Nothing goes to senior IT until the test passes.`, 'The tester replied "test passed" on the ticket.'],
        ['Senior IT approves the release', `The Access Manager raises a change request: rename ${testApp} to ${prodApp} and assign ${release_groups.join(', ')}. Senior IT approves or rejects it (npm run approve-change).`, 'The change request is approved.'],
        ['Release and tell people', `The Access Manager renames the app ${prodApp}, assigns ${release_groups.join(', ')} and disables the test user. ${governed ? `${governed.owner_name} approves who gets it from then on, and people can request it straight away.` : 'Then add the app to config/requestable-access.json so people can request it.'} Enforce SSO in the app if it has that option.`, 'A real user signs in; SSO is enforced; the app is requestable.'],
      ];
      let step = 0;
      for (const [title, d, pass] of steps) await sd.createTicket({ type: 'subtask', parent: project.id, step: ++step, summary: `${step}. ${title}`, description: `${d}\n\nChecked and passed when: ${pass}`, requester: 'help-desk-access-manager', priority: 'P3', category: 'access', assignee: step <= 2 || step >= 7 ? 'help-desk-access-manager' : step === 6 ? 'senior-it' : 'it-admin' });
      const rec = { app: app_name, key, test_app: testApp, prod_app: prodApp, protocol, provider, mode: live ? 'live' : 'simulated', app_id: app.id, values: app.values, admin_link: app.admin_link, test_group: { name: testGroupName, id: testGroup }, test_user: { login, id: user.id }, release_groups, requester, ticket: ticket_id, project: project.id, status: 'staged', staged_at: now() };
      if (governed) Object.assign(rec, { owner: governed.owner, origin });
      s.apps[key] = rec; save(s);
      await sd.updateTicket(ticket_id, { meta: { sso: { app: key, project: project.id } } });
      if (governed) {
        for (const sub of (await sd.listSubtasks(project.id)).filter((x) => x.step <= 2)) await sd.updateTicket(sub.id, { status: 'resolved' });
        await sd.addComment(ticket_id, { author: 'help-desk-access-manager', visibility: 'public', body: `Hi ${governed.owner_name.split(' ')[0]}, you've been named as the owner of ${app_name}. Before anyone gets it, please test it.\n\n1. Open a private browser window and sign in to ${app_name} as ${login}. ${live ? (user.password ? 'IT will give you the temporary password directly.' : user.how_to_sign_in) : 'This is a simulation, so there is no real sign-in to try.'}\n2. Check that the name and email are right.\n\nThen reply "test passed", or tell me what went wrong. Once senior IT approves the release, you'll be the one who approves who gets access.` });
        await apps.staged(app_name, { project: project.id, owner_ticket: ticket_id });
      }
      return { ...rec, ...(governed ? { owner_told: `${governed.owner_name} has been asked to test it on ${ticket_id}. Don't ask them again.` } : {}), how_to_sign_in: user.how_to_sign_in, secrets_saved_to: secretFile, secret_note: 'Secrets are only in that local file. Never put them in a ticket.' };
    },

    status({ app }) {
      const r = state().apps[slug(app)];
      if (!r) return { error: `No SSO setup for "${app}". Staged apps: ${Object.keys(state().apps).join(', ') || 'none'}` };
      return r;
    },
    list() { return Object.values(state().apps).map(({ app, status, provider, mode, project, ticket, test_user }) => ({ app, status, provider, mode, project, ticket, test_user: test_user.login })); },

    async releaseStatus({ app }) {
      const r = state().apps[slug(app)]; if (!r) throw new Error(`No SSO setup for "${app}"`);
      if (r.status === 'released') return { status: 'released', released_at: r.released_at };
      const v = await verdicts(r);
      return { status: v.test.status !== 'passed' ? `test_${v.test.status}` : v.change.status === 'approved' ? 'approved' : `change_${v.change.status}`, test: v.test, change: v.change, next: v.next };
    },

    // The test passed: ask senior IT to approve this exact release (governed apps only).
    async requestRelease({ app }) {
      const s = state(); const r = s.apps[slug(app)];
      if (!r?.owner) throw new Error(`"${app}" has no owner in the app register. Propose it with app_propose first.`);
      if (r.status === 'released') return { already_released: true, released_at: r.released_at };
      const v = await verdicts(r);
      if (v.test.status !== 'passed') throw new Error(v.next);
      if (['waiting', 'approved'].includes(v.change.status)) return { already_raised: true, ...v.change, next: v.next };
      const c = await apps.raiseChange({ ticket: r.ticket, risk: 'medium', bind: releaseBind(r), summary: `Release ${r.app} (${r.prod_app}), owned by ${r.owner}`, lines: [`Change: rename ${r.test_app} to ${r.prod_app}, create and assign ${r.release_groups.join(', ')}, switch off the test user.`, `Tested by: ${v.test.by}: "${v.test.said}"`, `Owner: ${r.owner}, who approves who gets access once it's live. Nobody is added by this release.`, `Project: ${r.project}`, 'Rollback: unassign the groups.'] });
      r.release_change = c.id; save(s);
      await apps.releaseRaised(r.app, c.id, v.test.by);
      return { change: c.id, next: 'Waiting for senior IT. Tell the owner the test result is in and the release is with senior IT. You are woken when they decide.' };
    },
    // The access group on its own, for an app that is already in use. Finds it first, so it's never made twice.
    async makeGroup(name, description) { const p = P(); return (await p.findGroup(name)) || p.createGroup(name, description); },
    // Used when ownership moves to someone else.
    async setOwner(app, email) {
      const r = state().apps[slug(app)];
      if (!r) return 'kept in the app register';
      const said = await ownerInIdp(r.app_id, email);
      const s = state(); s.apps[slug(app)].owner = email; save(s);
      return said;
    },

    // Assign the real groups, show it on dashboards, disable the test user. Refuses without the approval reply.
    async release({ app, groups }) {
      const s = state(); const r = s.apps[slug(app)];
      if (!r) throw new Error(`No SSO setup for "${app}"`);
      if (r.status === 'released') return { already_released: true, released_at: r.released_at };
      const v = await verdicts(r);
      if (v.test.status !== 'passed' || v.change.status !== 'approved') throw new Error(`Not ready to release. ${v.next}`);
      if (r.owner && groups?.length && JSON.stringify(groups) !== JSON.stringify(r.release_groups)) throw new Error(`Senior IT approved this release for ${r.release_groups.join(', ')} only.`);
      const want = groups?.length ? groups : r.release_groups;
      if (!want.length) throw new Error('Which groups should get the app? Ask the requester and pass them as groups.');
      const bad = want.map((g) => naming.check(g, 'group')).filter((x) => !x.ok);
      if (bad.length) throw new Error(`Group names don't follow the naming rules: ${bad.map((b) => `"${b.name}" (use "${b.suggestion}")`).join(', ')}.`);
      const p = P();
      if (r.prod_app) await p.renameApp(r.app_id, r.prod_app);
      const done = [], ids = {};
      for (const g of want) {
        const id = (await p.findGroup(g)) || (naming.check(g, 'app_group').ok ? await p.createGroup(g, `People who can use ${r.app}. Created by the Virtual IT Team, change ${v.change.change}.`) : null);
        if (!id) throw new Error(`Group "${g}" not found in ${r.provider === 'okta' ? 'Okta' : 'Entra'}. Nothing more was assigned after: ${done.join(', ') || 'none'}.`);
        await p.assignGroup(r.app_id, id); done.push(g); ids[g] = id;
      }
      await p.disableUser(r.test_user.id);
      Object.assign(r, { status: 'released', released_at: now(), released_to: done, tested_by: v.test.by, approved_by: v.change.by, change: v.change.change, test_user_disabled: true });
      let handover = {};
      if (!r.owner) save(s);
      else {
        const group = naming.appGroup(r.app, 'users');
        const owner_in_idp = await ownerInIdp(r.app_id, r.owner);
        const a = await apps.released(r.app, { group: { name: group, id: ids[group] }, approved_by: v.change.by, owner_in_idp });
        save(s); // only once the register has it, so a release that stopped halfway can be run again
        for (const sub of await sd.listSubtasks(r.project)) if (!['resolved', 'closed'].includes(sub.status)) await sd.updateTicket(sub.id, { status: 'resolved' });
        await sd.updateTicket(r.project, { status: 'resolved' });
        await sd.addComment(r.ticket, { author: 'help-desk-access-manager', visibility: 'public', body: `${r.app} is live and it's yours now. When someone asks for it, I'll message you and you reply "approve" or "reject". If you want someone else to own it, just tell me.` });
        await sd.updateTicket(r.ticket, { status: 'resolved', meta: { doc: { none: `App handover: see the app register and ${r.project}` } } });
        handover = { owner: a.owner, owner_in_identity_provider: owner_in_idp, owner_told: `The handover message is on ${r.ticket}. Don't send another.` };
      }
      return { ...handover, released: true, app: r.prod_app || r.app, groups: done, tested_by: v.test.by, approved_by: v.change.by, change: v.change.change, test_user_disabled: r.test_user.login, note: 'Show it on dashboards in the admin page if the app should be visible (it was created hidden), and enforce SSO in the app.' };
    },
  };
}
