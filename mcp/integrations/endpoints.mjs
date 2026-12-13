// Endpoint management, read-only: Microsoft Intune (Windows, Mac, mobile) and Jamf Pro (Mac, iPhone, iPad),
// either or both. The Infrastructure Engineer uses it to find configurations nobody uses, devices that stopped
// checking in, settings and OS versions that are out of date, and Apple devices missing security fixes
// (checked against the MacAdmins SOFA feed). It never changes a device or a policy; findings become a
// project ticket with a checklist for a person.
//
// Intune live: INTUNE_MODE=live (only Intune) or M365_MODE=live (all of Microsoft 365) + the Entra app (DeviceManagementConfiguration.Read.All,
//   DeviceManagementManagedDevices.Read.All, DeviceManagementServiceConfig.Read.All, ServiceMessage.Read.All).
// Jamf live: JAMF_MODE=live + JAMF_URL + JAMF_CLIENT_ID + JAMF_CLIENT_SECRET (an API client with read privileges).
// Neither live: a simulated Windows + Mac fleet (data/mock/endpoints.json).
import path from 'node:path';
import { readJson } from './lib.mjs';
import { cmpVersion } from './version.mjs';
import { createFeeds, patchStatus } from './feeds.mjs';
export { cmpVersion };

const DAY = 864e5;
const daysAgo = (iso) => (iso ? Math.floor((Date.now() - Date.parse(iso)) / DAY) : null);
const osFamily = (os = '') => (/mac|os x/i.test(os) ? 'macOS' : /windows/i.test(os) ? 'Windows' : /ios|ipad/i.test(os) ? 'iOS' : /android/i.test(os) ? 'Android' : os);
const TOOL = { intune: 'Intune', jamf: 'Jamf Pro' };

export function createEndpoints({ env = {}, dataDir, configDir, fetchImpl = fetch }) {
  const intuneLive = !!((env.INTUNE_MODE === 'live' || env.M365_MODE === 'live') && env.AZURE_TENANT_ID && env.AZURE_CLIENT_ID && env.AZURE_CLIENT_SECRET && env.VIT_IDENTITY_PROVIDER !== 'okta');
  const jamfLive = !!(env.JAMF_MODE === 'live' && env.JAMF_URL && env.JAMF_CLIENT_ID && env.JAMF_CLIENT_SECRET);
  const live = intuneLive || jamfLive;
  const baseline = () => ({ stale_after_days: 14, unused_after_days: 30, review_policies_older_than_days: 365, minimum_os: {}, certificate_warning_days: 30, ...readJson(path.join(configDir, 'endpoint-baseline.json'), {}) });

  // ---- Microsoft Graph (Intune) ----
  let token = null;
  async function graph(p, version = 'v1.0') {
    if (!token || token.exp < Date.now() + 60000) {
      const r = await fetchImpl(`https://login.microsoftonline.com/${env.AZURE_TENANT_ID}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: env.AZURE_CLIENT_ID, client_secret: env.AZURE_CLIENT_SECRET, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }) });
      const j = await r.json(); if (!r.ok) throw new Error(`Microsoft sign-in failed: ${j.error_description || r.status}`);
      token = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
    }
    let url = `https://graph.microsoft.com/${version}${p}`, out = [];
    while (url) {
      const r = await fetchImpl(url, { headers: { authorization: `Bearer ${token.value}` } });
      const text = await r.text(); if (!r.ok) throw new Error(`Graph GET ${p} -> ${r.status}: ${text.slice(0, 200)}`);
      const j = JSON.parse(text);
      if (!Array.isArray(j.value)) return j;
      out = out.concat(j.value); url = j['@odata.nextLink'] || null;
    }
    return out;
  }
  async function intuneInventory() {
    const devices = (await graph('/deviceManagement/managedDevices?$select=id,deviceName,operatingSystem,osVersion,lastSyncDateTime,complianceState,userPrincipalName,isEncrypted'))
      .map((d) => ({ id: d.id, source: 'intune', name: d.deviceName, os: d.operatingSystem, os_version: d.osVersion, user: d.userPrincipalName || null, last_sync: d.lastSyncDateTime, compliance: d.complianceState, encrypted: d.isEncrypted }));
    const conf = async (p, kind) => {
      const items = await graph(`${p}?$expand=assignments`);
      const out = [];
      for (const c of items) {
        let applied = null, errors = null;
        try { const o = await graph(`${p}/${c.id}/deviceStatusOverview`); applied = (o.successCount || 0) + (o.errorCount || 0) + (o.conflictCount || 0) + (o.pendingCount || 0); errors = (o.errorCount || 0) + (o.conflictCount || 0); } catch {}
        out.push({ id: c.id, source: 'intune', name: c.displayName, kind, platform: (c['@odata.type'] || '').replace('#microsoft.graph.', ''), assigned_groups: (c.assignments || []).map((a) => a.target?.groupId || a.target?.['@odata.type']?.replace('#microsoft.graph.', '') || 'assigned'), devices_applied: applied, errors, modified: c.lastModifiedDateTime, min_os: c.osMinimumVersion || null });
      }
      return out;
    };
    const configurations = [...await conf('/deviceManagement/deviceConfigurations', 'configuration'), ...await conf('/deviceManagement/deviceCompliancePolicies', 'compliance')];
    const certificates = [];
    try { const a = await graph('/deviceManagement/applePushNotificationCertificate'); if (a?.expirationDateTime) certificates.push({ name: 'Apple MDM push certificate (Intune)', expires: a.expirationDateTime }); } catch {}
    return { devices, configurations, certificates };
  }
  // Microsoft 365 Message Center posts about Intune, Windows, Entra and Defender (needs ServiceMessage.Read.All).
  async function messageCenter(days) {
    if (!intuneLive) return [];
    const since = new Date(Date.now() - days * DAY).toISOString();
    const msgs = await graph(`/admin/serviceAnnouncement/messages?$filter=lastModifiedDateTime ge ${since}`);
    return msgs.filter((m) => (m.services || []).some((s) => /intune|windows|entra|defender|endpoint/i.test(s)))
      .map((m) => ({ vendor: 'Microsoft', feed: 'Microsoft 365 Message Center', title: `${m.id}: ${m.title}`, link: `https://admin.microsoft.com/#/MessageCenter/:/messages/${m.id}`, date: m.lastModifiedDateTime, summary: [m.category, (m.services || []).join(', '), m.actionRequiredByDateTime ? `action needed by ${m.actionRequiredByDateTime.slice(0, 10)}` : ''].filter(Boolean).join(' · ') }));
  }

  // ---- Jamf Pro ----
  let jtoken = null;
  const jbase = () => String(env.JAMF_URL || '').replace(/\/+$/, '');
  async function jamf(p) {
    if (!jtoken || jtoken.exp < Date.now() + 60000) {
      const r = await fetchImpl(`${jbase()}/api/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: env.JAMF_CLIENT_ID, client_secret: env.JAMF_CLIENT_SECRET, grant_type: 'client_credentials' }) });
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`Jamf sign-in failed: ${r.status}`);
      jtoken = { value: j.access_token, exp: Date.now() + (j.expires_in || 300) * 1000 };
    }
    const r = await fetchImpl(`${jbase()}${p}`, { headers: { authorization: `Bearer ${jtoken.value}`, accept: 'application/json' } });
    const text = await r.text(); if (!r.ok) throw new Error(`Jamf GET ${p} -> ${r.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text);
  }
  const jamfScope = (s = {}, allKey) => {
    if (s[allKey]) return [allKey === 'all_computers' ? 'All computers' : 'All mobile devices'];
    const names = (arr) => (arr || []).map((x) => x.name || x.id);
    const out = [...names(s.computer_groups), ...names(s.mobile_device_groups), ...names(s.buildings), ...names(s.departments), ...names(s.jss_user_groups)];
    const direct = (s.computers || []).length + (s.mobile_devices || []).length + (s.jss_users || []).length;
    if (direct) out.push(`${direct} device(s)/user(s) directly`);
    return out;
  };
  async function jamfInventory() {
    const devices = [];
    for (let page = 0; page < 50; page++) {
      const j = await jamf(`/api/v1/computers-inventory?section=GENERAL&section=OPERATING_SYSTEM&section=DISK_ENCRYPTION&section=USER_AND_LOCATION&page=${page}&page-size=200`);
      for (const c of j.results || []) {
        const fv = c.diskEncryption?.bootPartitionEncryptionDetails?.partitionFileVault2State;
        devices.push({ id: `jamf-c-${c.id}`, source: 'jamf', name: c.general?.name, os: 'macOS', os_version: c.operatingSystem?.version, user: c.userAndLocation?.email || c.userAndLocation?.username || null, last_sync: c.general?.lastContactTime || c.general?.reportDate, compliance: null, encrypted: fv ? fv === 'ENCRYPTED' : null });
      }
      if ((j.results || []).length < 200) break;
    }
    try {
      const list = await jamf('/api/v2/mobile-devices?page=0&page-size=500');
      for (const m of (list.results || []).slice(0, 500)) {
        let d = {}; try { d = await jamf(`/api/v2/mobile-devices/${m.id}/detail`); } catch {}
        devices.push({ id: `jamf-m-${m.id}`, source: 'jamf', name: m.name, os: d.type === 'tvos' ? 'tvOS' : 'iOS', os_version: d.osVersion || null, user: d.location?.emailAddress || m.username || null, last_sync: d.lastInventoryUpdateTimestamp || null, compliance: null, encrypted: null });
      }
    } catch {}
    const configurations = [];
    const profiles = async (listPath, listKey, itemKey, allKey, platform) => {
      let list = []; try { list = (await jamf(listPath))[listKey] || []; } catch { return; }
      for (const p of list) {
        try {
          const d = (await jamf(`${listPath}/id/${p.id}`))[itemKey] || {};
          configurations.push({ id: `jamf-${platform}-${p.id}`, source: 'jamf', name: d.general?.name || p.name, kind: 'configuration', platform, assigned_groups: jamfScope(d.scope, allKey), devices_applied: null, errors: null, modified: null, min_os: null });
        } catch {}
      }
    };
    await profiles('/JSSResource/osxconfigurationprofiles', 'os_x_configuration_profiles', 'os_x_configuration_profile', 'all_computers', 'macOS');
    await profiles('/JSSResource/mobiledeviceconfigurationprofiles', 'configuration_profiles', 'configuration_profile', 'all_mobile_devices', 'iOS');
    return { devices, configurations, certificates: [] };
  }

  const feeds = createFeeds({ dataDir, configDir, fetchImpl, extra: (days) => messageCenter(days) });

  // Everything in one normalised shape, from every live source (or the simulated fleet).
  async function inventory() {
    if (!live) {
      const m = readJson(path.join(dataDir, 'mock', 'endpoints.json'), { devices: [], configurations: [], certificates: [] });
      const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
      return {
        source: 'simulated',
        devices: m.devices.map(({ last_sync_days_ago, ...d }) => ({ source: 'intune', ...d, last_sync: ago(last_sync_days_ago) })),
        configurations: m.configurations.map(({ modified_days_ago, ...c }) => ({ source: 'intune', ...c, modified: ago(modified_days_ago) })),
        certificates: m.certificates.map((c) => ({ name: c.name, expires: new Date(Date.now() + c.expires_in_days * DAY).toISOString() })),
      };
    }
    const parts = [], sources = [], errors = [];
    if (intuneLive) { try { parts.push(await intuneInventory()); sources.push('intune'); } catch (e) { errors.push(`Intune: ${e.message}`); } }
    if (jamfLive) { try { parts.push(await jamfInventory()); sources.push('jamf'); } catch (e) { errors.push(`Jamf: ${e.message}`); } }
    if (!parts.length) throw new Error(errors.join('; '));
    return { source: sources.join('+'), errors, devices: parts.flatMap((p) => p.devices), configurations: parts.flatMap((p) => p.configurations), certificates: parts.flatMap((p) => p.certificates) };
  }

  return {
    mode: live ? `live (${[intuneLive && 'Intune', jamfLive && 'Jamf Pro'].filter(Boolean).join(' + ')})` : 'simulated',
    inventory,
    updates: (o) => feeds.updates(o),

    // The review: each finding has a stable key (so a re-run doesn't duplicate tasks), what's wrong, and what to do.
    async review() {
      const b = baseline();
      const inv = await inventory();
      let sofa = {}; try { sofa = await feeds.sofa(); } catch {}
      const findings = [];
      const add = (key, area, title, detail, action) => findings.push({ key, area, title, detail, action });

      for (const c of inv.configurations) {
        const age = daysAgo(c.modified), tool = TOOL[c.source] || 'the MDM';
        if (!c.assigned_groups?.length) add(`unused:${c.id}`, 'Unused configuration', `"${c.name}" isn't assigned to anyone`, `${tool} profile, not scoped to any group or device.${age !== null ? ` Last changed ${age} days ago.` : ''}`, 'Check nobody needs it, then retire it (or scope it if it was forgotten).');
        else if (c.devices_applied === 0 && age >= b.unused_after_days) add(`unused:${c.id}`, 'Unused configuration', `"${c.name}" applies to no devices`, `Assigned to ${c.assigned_groups.join(', ')} but reaches 0 devices.`, 'Check the target group, or retire the profile.');
        if (c.errors > 0) add(`errors:${c.id}`, 'Configuration errors', `"${c.name}" fails on ${c.errors} device(s)`, `${c.errors} error(s) or conflict(s) out of ${c.devices_applied} device(s).`, c.source === 'jamf' ? 'Open the profile in Jamf Pro > Logs, fix the failing payload.' : 'Open the profile in Intune > Device status, fix the failing setting or conflict.');
        if (age !== null && age >= b.review_policies_older_than_days && c.assigned_groups?.length) add(`old:${c.id}`, 'Out of date', `"${c.name}" hasn't been reviewed in ${age} days`, `Last changed ${age} days ago; settings and OS options have moved on since.`, c.source === 'jamf' ? 'Review against current Apple and Jamf guidance and rebuild it (consider Declarative Device Management).' : 'Review against current Microsoft/Apple recommendations and re-save or rebuild it (Settings catalog).');
        const minWanted = b.minimum_os[osFamily(c.platform)];
        if (c.kind === 'compliance' && c.min_os && minWanted && cmpVersion(c.min_os, minWanted) < 0) add(`minos:${c.id}`, 'Out of date', `"${c.name}" allows ${osFamily(c.platform)} ${c.min_os}`, `Your baseline is ${minWanted}.`, `Raise the minimum OS version to ${minWanted} (warn users first, with a grace period).`);
      }
      for (const d of inv.devices) {
        const ago = daysAgo(d.last_sync), fam = osFamily(d.os), tool = TOOL[d.source] || 'the MDM';
        const stale = ago !== null && ago >= b.stale_after_days;
        if (stale) add(`stale:${d.id}`, 'Not checking in', `${d.name} last checked in ${ago} days ago`, `${fam} ${d.os_version}, user ${d.user || 'none'}, managed by ${tool}.`, d.user ? `Contact the user (is it lost, broken or unused?). If it is gone, retire it in ${tool} and update the asset register.` : `Find the device (shared or room PC?), or retire it in ${tool}.`);
        if (stale || !d.os_version) { if (d.encrypted === false) add(`enc:${d.id}`, 'Security', `${d.name} isn't encrypted`, `User ${d.user || 'none'}.`, 'Turn on FileVault/BitLocker (check the encryption profile reaches this device).'); continue; }
        const ps = (fam === 'macOS' || fam === 'iOS') ? patchStatus(sofa[fam], d.os_version) : null;
        const minWanted = b.minimum_os[fam];
        if (ps && !ps.supported) add(`unsupported:${d.id}`, 'Out of date', `${d.name} is on ${fam} ${ps.major}, which no longer gets security updates`, `${fam} ${d.os_version}. User ${d.user || 'none'}. Newest is ${fam} ${ps.newest_major}.`, `Upgrade to ${fam} ${ps.newest_major} (or the one before) through ${tool}; replace it if the hardware can't run it.`);
        else if (minWanted && cmpVersion(d.os_version, minWanted) < 0) add(`os:${d.id}`, 'Out of date', `${d.name} is on ${fam} ${d.os_version}`, `Baseline is ${minWanted}. User ${d.user || 'none'}.`, 'Update the OS (or replace the device if it can\'t be updated).');
        if (ps && ps.supported && ps.behind > 0) {
          if (ps.exploited.length) add(`patch:${d.id}:${ps.latest}`, 'Security', `${d.name} is missing ${ps.exploited.length} actively exploited fix(es)`, `${fam} ${d.os_version}; ${fam} ${ps.latest} fixes ${ps.exploited.join(', ')} (source: MacAdmins SOFA). User ${d.user || 'none'}.`, `Push ${fam} ${ps.latest} with a deadline through ${tool} (DDM software update / managed update), and chase the user if it doesn't install within 7 days.`);
          else add(`patch:${d.id}:${ps.latest}`, 'Out of date', `${d.name} is ${ps.behind} update(s) behind ${fam} ${ps.latest}`, `${fam} ${d.os_version}. User ${d.user || 'none'}.`, `Let the next ${tool} update deadline pick it up; check it does.`);
        }
        if (d.encrypted === false) add(`enc:${d.id}`, 'Security', `${d.name} isn't encrypted`, `User ${d.user || 'none'}.`, 'Turn on FileVault/BitLocker (check the encryption profile reaches this device).');
      }
      for (const c of inv.certificates) {
        const left = Math.ceil((Date.parse(c.expires) - Date.now()) / DAY);
        if (left <= b.certificate_warning_days) add(`cert:${c.name}`, 'Expiring', `${c.name} expires in ${left} days`, `Expires ${c.expires.slice(0, 10)}.`, 'Renew it with the same Apple ID before it expires, or every Apple device stops being managed.');
      }
      const counts = findings.reduce((m, f) => ({ ...m, [f.area]: (m[f.area] || 0) + 1 }), {});
      return { source: inv.source, apple_release_data: sofa.source || 'unavailable', devices: inv.devices.length, configurations: inv.configurations.length, findings, counts, ...(inv.errors?.length ? { errors: inv.errors } : {}) };
    },
  };
}

// Turns review findings into one project ticket with a checklist (a subtask per finding), for a person to work.
// Re-running adds only new findings to the open project.
export async function openEndpointProject(sd, { findings, owner = 'it-admin', requester = 'infrastructure-engineer' }) {
  const open = (await sd.search({ limit: 200 })).find((t) => t.type === 'project' && t.meta?.kind === 'endpoint-review' && !['resolved', 'closed'].includes(t.status));
  const summary = `Endpoint review ${new Date().toISOString().slice(0, 10)}: ${findings.length} item(s) to do`;
  const parent = open || await sd.createTicket({ type: 'project', summary, description: 'Checklist from the Infrastructure Engineer\'s review. Tick each subtask off as you go.', requester, priority: 'P3', category: 'endpoint', assignee: owner, meta: { kind: 'endpoint-review', keys: [] } });
  const have = new Set((await sd.getTicket(parent.id)).meta?.keys || []);
  const added = [];
  let step = (await sd.listSubtasks(parent.id)).length;
  for (const f of findings) {
    if (have.has(f.key)) continue;
    const t = await sd.createTicket({ type: 'subtask', parent: parent.id, step: ++step, summary: `[${f.area}] ${f.title}`, description: `${f.detail}\n\nTo do: ${f.action}`, requester, priority: f.area === 'Expiring' || f.area === 'Security' ? 'P2' : 'P3', category: 'endpoint', assignee: owner, meta: { key: f.key } });
    added.push(t.id); have.add(f.key);
  }
  await sd.updateTicket(parent.id, { meta: { keys: [...have] }, ...(open && added.length ? { summary: `Endpoint review ${new Date().toISOString().slice(0, 10)}: ${have.size} item(s) to do` } : {}) });
  return { project: parent.id, created: !open, added: added.length, subtasks: added, total_items: have.size };
}
