// Network: sites, offices and Wi-Fi, read-only, across vendors. One normalised view of every site:
// its devices (access points, switches, gateways, firewalls) and its Wi-Fi networks (SSIDs).
//
// Built-in read-only adapters (each switches on when its keys are in .env):
//   UniFi     UNIFI_MODE=live + UNIFI_API_KEY (Site Manager, api.ui.com). Optional UNIFI_CONSOLE_URL + UNIFI_LOCAL_API_KEY
//             (the console's Network integration API) for per-site devices and Wi-Fi.
//   Meraki    MERAKI_MODE=live + MERAKI_API_KEY + MERAKI_ORG_ID (Cisco Meraki Dashboard API).
//   Mist      MIST_MODE=live + MIST_API_TOKEN + MIST_ORG_ID (+ MIST_HOST for EU/APAC clouds) (Juniper Mist).
//   PAN-OS    PANOS_MODE=live + PANOS_HOSTS (comma list) + PANOS_API_KEY (Palo Alto firewalls, version check only).
// Anything else (Cisco Catalyst Center, HPE Aruba, Fortinet...) plugs in as the vendor's own MCP server through
// config/extra-mcp-servers.json. Nothing here ever changes a device or a setting.
// Nothing live: a simulated set of offices (data/mock/network.json).
import path from 'node:path';
import { readJson } from '../integrations/lib.mjs';
import { cmpVersion } from '../integrations/version.mjs';

const H = 3600e3;

export function createNetwork({ env = {}, dataDir, configDir, fetchImpl = fetch }) {
  const on = {
    unifi: env.UNIFI_MODE === 'live' && !!(env.UNIFI_API_KEY || (env.UNIFI_CONSOLE_URL && env.UNIFI_LOCAL_API_KEY)),
    meraki: env.MERAKI_MODE === 'live' && !!(env.MERAKI_API_KEY && env.MERAKI_ORG_ID),
    mist: env.MIST_MODE === 'live' && !!(env.MIST_API_TOKEN && env.MIST_ORG_ID),
    panos: env.PANOS_MODE === 'live' && !!(env.PANOS_HOSTS && env.PANOS_API_KEY),
  };
  const live = Object.values(on).some(Boolean);
  const baseline = () => ({ offline_after_hours: 1, max_clients_per_ap: 40, guest_ssid_pattern: 'guest|visitor', min_versions: {}, ...readJson(path.join(configDir, 'network-baseline.json'), {}) });

  const get = async (url, headers) => {
    const r = await fetchImpl(url, { headers: { accept: 'application/json', ...headers }, signal: AbortSignal.timeout(20000) });
    const t = await r.text(); if (!r.ok) throw new Error(`GET ${url.replace(/\?.*/, '')} -> ${r.status}: ${t.slice(0, 160)}`);
    return t.trim().startsWith('<') ? t : JSON.parse(t);
  };
  // Normalised Wi-Fi security: open | wep | wpa | wpa2-psk | wpa3-psk | wpa2-enterprise | wpa3-enterprise | open-portal
  const sec = (s) => String(s || '').toLowerCase();

  async function unifi() {
    const sites = [];
    if (env.UNIFI_CONSOLE_URL && env.UNIFI_LOCAL_API_KEY) {
      const base = `${env.UNIFI_CONSOLE_URL.replace(/\/+$/, '')}/proxy/network/integration/v1`, h = { 'X-API-KEY': env.UNIFI_LOCAL_API_KEY };
      for (const s of (await get(`${base}/sites?limit=200`, h)).data || []) {
        const devices = ((await get(`${base}/sites/${s.id}/devices?limit=200`, h)).data || []).map((d) => ({ id: `unifi-${d.id}`, name: d.name, model: d.model, type: /u6|u7|uap|ac|nano|lite|pro|mesh/i.test(d.model || '') && !/usw|udm|ucg|uxg|usg/i.test(d.model || '') ? 'ap' : 'switch', status: String(d.state || '').toLowerCase() === 'online' ? 'online' : 'offline', firmware: d.firmwareVersion || null, update_available: !!d.firmwareUpdatable, clients: null }));
        let wifi = []; try { wifi = ((await get(`${base}/sites/${s.id}/wifi/broadcasts?limit=200`, h)).data || []).map((w) => ({ ssid: w.name, enabled: w.enabled !== false, security: sec(w.securityConfiguration?.type || w.security), guest_isolation: !!(w.clientIsolationEnabled ?? w.isolation), vlan: w.network?.vlanId ?? null })); } catch { wifi = null; }
        sites.push({ id: `unifi-${s.id}`, vendor: 'UniFi', name: s.name, devices, wifi });
      }
      return sites;
    }
    const h = { 'X-API-KEY': env.UNIFI_API_KEY };
    const hostSites = (await get('https://api.ui.com/v1/sites', h)).data || [];
    const hosts = (await get('https://api.ui.com/v1/devices', h)).data || [];
    for (const s of hostSites) {
      const devs = hosts.filter((x) => x.hostId === s.hostId).flatMap((x) => x.devices || []);
      sites.push({ id: `unifi-${s.siteId}`, vendor: 'UniFi', name: s.meta?.desc || s.meta?.name || s.siteId, devices: devs.map((d) => ({ id: `unifi-${d.id}`, name: d.name, model: d.model, type: d.isConsole ? 'gateway' : /uap|u6|u7|nano|mesh/i.test(d.model || '') ? 'ap' : 'switch', status: d.status === 'online' ? 'online' : 'offline', firmware: d.version || null, update_available: d.firmwareStatus === 'updateAvailable', clients: null })), wifi: null });
    }
    return sites;
  }

  async function meraki() {
    const base = (env.MERAKI_BASE_URL || 'https://api.meraki.com/api/v1').replace(/\/+$/, ''), h = { authorization: `Bearer ${env.MERAKI_API_KEY}` }, org = env.MERAKI_ORG_ID;
    const nets = await get(`${base}/organizations/${org}/networks?perPage=1000`, h);
    const devs = await get(`${base}/organizations/${org}/devices?perPage=1000`, h);
    const stat = new Map((await get(`${base}/organizations/${org}/devices/statuses?perPage=1000`, h)).map((s) => [s.serial, s]));
    const type = (p) => ({ wireless: 'ap', switch: 'switch', appliance: 'gateway', cellularGateway: 'gateway' }[p] || p);
    const sites = [];
    for (const n of nets) {
      let wifi = null;
      if ((n.productTypes || []).includes('wireless')) {
        try {
          wifi = (await get(`${base}/networks/${n.id}/wireless/ssids`, h)).filter((s) => s.enabled).map((s) => {
            const enterprise = /8021x|radius/i.test(s.authMode) && s.authMode !== 'open-with-radius';
            const v = /wpa3/i.test(s.wpaEncryptionMode || '') ? 'wpa3' : 'wpa2';
            return { ssid: s.name, enabled: true, security: s.authMode === 'open' ? (s.splashPage && s.splashPage !== 'None' ? 'open-portal' : 'open') : /wep/i.test(s.encryptionMode || '') ? 'wep' : enterprise ? `${v}-enterprise` : `${v}-psk`, guest_isolation: s.ipAssignmentMode === 'NAT mode' || s.lanIsolationEnabled === true, vlan: s.defaultVlanId ?? null };
          });
        } catch {}
      }
      sites.push({ id: `meraki-${n.id}`, vendor: 'Meraki', name: n.name, devices: devs.filter((d) => d.networkId === n.id).map((d) => { const s = stat.get(d.serial) || {}; return { id: `meraki-${d.serial}`, name: d.name || d.serial, model: d.model, type: type(d.productType), status: s.status === 'online' || s.status === 'alerting' ? 'online' : 'offline', last_seen: s.lastReportedAt || null, firmware: d.firmware || null, update_available: null, clients: null }; }), wifi });
    }
    return sites;
  }

  async function mist() {
    const base = `https://${env.MIST_HOST || 'api.mist.com'}/api/v1`, h = { authorization: `Token ${env.MIST_API_TOKEN}` };
    const sites = [];
    for (const s of await get(`${base}/orgs/${env.MIST_ORG_ID}/sites`, h)) {
      let devices = [], wifi = null;
      try { devices = (await get(`${base}/sites/${s.id}/stats/devices?type=all`, h)).map((d) => ({ id: `mist-${d.mac || d.id}`, name: d.name || d.mac, model: d.model, type: d.type === 'gateway' ? 'gateway' : d.type === 'switch' ? 'switch' : 'ap', status: d.status === 'connected' ? 'online' : 'offline', last_seen: d.last_seen ? new Date(d.last_seen * 1000).toISOString() : null, firmware: d.version || null, update_available: null, clients: d.num_clients ?? null })); } catch {}
      try { wifi = (await get(`${base}/sites/${s.id}/wlans/derived`, h)).filter((w) => w.enabled !== false).map((w) => { const t = w.auth?.type || 'open'; const v = (w.auth?.pairwise || []).some((p) => /wpa3/.test(p)) ? 'wpa3' : 'wpa2'; return { ssid: w.ssid, enabled: true, security: t === 'open' ? (w.portal?.enabled ? 'open-portal' : 'open') : t === 'wep' ? 'wep' : t === 'eap' ? `${v}-enterprise` : `${v}-psk`, guest_isolation: !!w.isolation, vlan: w.vlan_id ?? null }; }); } catch {}
      sites.push({ id: `mist-${s.id}`, vendor: 'Juniper Mist', name: s.name, devices, wifi });
    }
    return sites;
  }

  async function panos() {
    const devices = [];
    for (const host of env.PANOS_HOSTS.split(',').map((x) => x.trim()).filter(Boolean)) {
      try {
        const x = await get(`https://${host}/api/?type=op&cmd=${encodeURIComponent('<show><system><info></info></system></show>')}`, { 'X-PAN-KEY': env.PANOS_API_KEY, accept: 'application/xml' });
        const tag = (t) => (String(x).match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1] || null;
        devices.push({ id: `panos-${host}`, name: tag('hostname') || host, model: tag('model'), type: 'firewall', status: 'online', firmware: tag('sw-version'), update_available: null, clients: null });
      } catch { devices.push({ id: `panos-${host}`, name: host, model: null, type: 'firewall', status: 'offline', firmware: null, update_available: null, clients: null }); }
    }
    return devices.length ? [{ id: 'panos', vendor: 'Palo Alto', name: 'Firewalls', devices, wifi: [] }] : [];
  }

  async function sites() {
    if (!live) {
      const m = readJson(path.join(dataDir, 'mock', 'network.json'), { sites: [] });
      return { source: 'simulated', sites: m.sites.map((s) => ({ ...s, devices: s.devices.map(({ offline_hours, ...d }) => ({ ...d, last_seen: offline_hours ? new Date(Date.now() - offline_hours * H).toISOString() : new Date().toISOString() })) })) };
    }
    const out = [], errors = [], used = [];
    for (const [k, fn] of Object.entries({ unifi, meraki, mist, panos })) {
      if (!on[k]) continue;
      try { out.push(...await fn()); used.push(k); } catch (e) { errors.push(`${k}: ${e.message}`); }
    }
    if (!out.length && errors.length) throw new Error(errors.join('; '));
    return { source: used.join('+'), sites: out, ...(errors.length ? { errors } : {}) };
  }

  return {
    mode: live ? `live (${Object.keys(on).filter((k) => on[k]).join(', ')})` : 'simulated',
    sites,
    async site(name) {
      const all = (await sites()).sites;
      const q = String(name).toLowerCase();
      return all.find((s) => s.id.toLowerCase() === q || s.name.toLowerCase() === q) || all.find((s) => s.name.toLowerCase().includes(q)) || null;
    },
    // Read-only health check of every site. Each finding has a stable key so re-runs don't duplicate work.
    async review({ site } = {}) {
      const b = baseline(), inv = await sites();
      const guest = new RegExp(b.guest_ssid_pattern, 'i');
      const findings = [];
      const add = (key, area, s, title, detail, action) => findings.push({ key, area, site: s.name, title, detail, action });
      for (const s of inv.sites.filter((x) => !site || x.name.toLowerCase().includes(String(site).toLowerCase()) || x.id === site)) {
        for (const d of s.devices) {
          const kind = { ap: 'Access point', switch: 'Switch', gateway: 'Gateway', firewall: 'Firewall' }[d.type] || 'Device';
          if (d.status !== 'online') add(`offline:${d.id}`, 'Offline', s, `${kind} ${d.name} at ${s.name} is offline`, `${d.model || ''} ${d.last_seen ? `last seen ${d.last_seen.slice(0, 16).replace('T', ' ')}` : ''}`.trim(), d.type === 'ap' ? 'Check PoE on the switch port and the cable, power-cycle the port, then the AP. Replace it if it stays down.' : 'Check power and uplink on site; if a gateway/firewall is down, treat as P1.');
          if (d.update_available) add(`firmware:${d.id}:${d.firmware}`, 'Firmware', s, `${d.name} at ${s.name} has a firmware update`, `${d.model || ''} on ${d.firmware}.`, 'Schedule the update out of hours for the whole site (APs in batches), after reading the release notes.');
          const min = b.min_versions[d.type === 'firewall' ? 'panos' : d.model];
          if (min && d.firmware && cmpVersion(d.firmware.replace(/[^\d.]/g, ''), min) < 0) add(`firmware:${d.id}:${d.firmware}`, 'Firmware', s, `${d.name} is on ${d.firmware}, below ${min}`, `${kind} at ${s.name}.`, `Upgrade to ${min} or later in a maintenance window (HA pair: passive first).`);
          if (d.type === 'ap' && d.clients > b.max_clients_per_ap) add(`busy:${d.id}`, 'Capacity', s, `${d.name} at ${s.name} has ${d.clients} clients`, `Baseline is ${b.max_clients_per_ap} per AP.`, 'Look at the floor plan: add an AP near it, or lower its power so neighbours share the load.');
        }
        if (s.wifi === null && s.vendor) add(`nowifi:${s.id}`, 'Visibility', s, `Can't read Wi-Fi settings for ${s.name}`, `The ${s.vendor} connection doesn't expose SSIDs with these keys.`, s.vendor === 'UniFi' ? 'Add UNIFI_CONSOLE_URL and UNIFI_LOCAL_API_KEY (the console\'s own API key) to .env.' : 'Check the API key has read access to wireless settings.');
        for (const w of s.wifi || []) {
          const isGuest = guest.test(w.ssid);
          if (w.security === 'wep' || w.security === 'wpa') add(`weak:${s.id}:${w.ssid}`, 'Wi-Fi security', s, `"${w.ssid}" at ${s.name} uses ${w.security.toUpperCase()}`, 'Broken encryption; can be cracked in minutes.', 'Move it to WPA2/WPA3 now; replace any device that can\'t join.');
          else if ((w.security === 'open' || w.security === 'open-portal') && !isGuest) add(`open:${s.id}:${w.ssid}`, 'Wi-Fi security', s, `"${w.ssid}" at ${s.name} is an open network`, 'No password and not named as guest Wi-Fi.', 'Secure it (WPA3-Enterprise for staff, or rename and isolate it as guest).');
          else if (isGuest && !w.guest_isolation) add(`guest:${s.id}:${w.ssid}`, 'Wi-Fi security', s, `Guest Wi-Fi "${w.ssid}" at ${s.name} isn't isolated`, 'Guests may reach internal devices.', 'Turn on client isolation / put it on its own VLAN with internet-only firewall rules.');
          else if (!isGuest && /psk/.test(w.security)) add(`psk:${s.id}:${w.ssid}`, 'Wi-Fi security', s, `Staff Wi-Fi "${w.ssid}" at ${s.name} uses a shared password`, `${w.security.toUpperCase()}; leavers keep the password.`, 'Plan a move to 802.1X (WPA2/WPA3-Enterprise) with certificates pushed by Intune/Jamf, or rotate the password after leavers.');
        }
      }
      const counts = findings.reduce((m, f) => ({ ...m, [f.area]: (m[f.area] || 0) + 1 }), {});
      return { source: inv.source, sites: inv.sites.length, findings, counts, ...(inv.errors ? { errors: inv.errors } : {}) };
    },
  };
}

// A network project for a site or office: one project ticket, a subtask per step from a template, each with
// what to do and what "checked and passed" means. Findings from a review can be added as extra subtasks.
// Re-running for the same site and template adds only new items.
export async function openNetworkProject(sd, { configDir, site, template = 'new-site-wifi', title, notes = '', findings = [], owner = 'infrastructure-engineer', requester = 'infrastructure-engineer', due }) {
  const templates = readJson(path.join(configDir, 'network-project-templates.json'), { templates: {} }).templates;
  const tpl = templates[template];
  if (!tpl) throw new Error(`Unknown template "${template}". Use one of: ${Object.keys(templates).join(', ')}`);
  const kind = `network:${template}:${String(site).toLowerCase()}`;
  const open = (await sd.search({ limit: 300 })).find((t) => t.type === 'project' && t.meta?.kind === kind && !['resolved', 'closed'].includes(t.status));
  const parent = open || await sd.createTicket({ type: 'project', summary: title || `${tpl.name}: ${site}`, description: `${tpl.description}\n\nSite: ${site}${due ? `\nTarget date: ${due}` : ''}${notes ? `\n\n${notes}` : ''}\n\nEach subtask says what "checked and passed" means. Close it only when that's true.`, requester, priority: 'P3', category: 'network', assignee: owner, meta: { kind, site, template, keys: [] } });
  const have = new Set((await sd.getTicket(parent.id)).meta?.keys || []);
  let step = (await sd.listSubtasks(parent.id)).length;
  const added = [];
  const items = [
    ...tpl.steps.map((s, i) => ({ key: `step:${i + 1}`, summary: `${i + 1}. ${s.title}`, description: `${s.do}\n\nChecked and passed when: ${s.pass}${s.owner_hint ? `\n\nUsually done by: ${s.owner_hint}` : ''}`, priority: 'P3' })),
    ...findings.map((f) => ({ key: f.key, summary: `[${f.area}] ${f.title}`, description: `${f.detail}\n\nTo do: ${f.action}\n\nChecked and passed when: the next network review no longer reports it.`, priority: f.area === 'Offline' || f.area === 'Wi-Fi security' ? 'P2' : 'P3' })),
  ];
  for (const it of items) {
    if (have.has(it.key)) continue;
    const t = await sd.createTicket({ type: 'subtask', parent: parent.id, step: ++step, summary: it.summary, description: it.description, requester, priority: it.priority, category: 'network', assignee: owner, meta: { key: it.key } });
    added.push(t.id); have.add(it.key);
  }
  await sd.updateTicket(parent.id, { meta: { keys: [...have] } });
  return { project: parent.id, created: !open, template, added: added.length, subtasks: added, total_items: have.size };
}
