// Security alerts in from any platform (Datadog, Splunk, CrowdStrike, Jamf Protect, Microsoft Defender/Sentinel,
// or anything that can send a webhook), normalised, de-duplicated, turned into a service desk ticket each,
// and announced straight away on Slack/Teams. Read-only: nothing here contains or changes anything.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const now = () => new Date().toISOString();
const SEV = ['info', 'low', 'medium', 'high', 'critical'];
const PRIORITY = { critical: 'P1', high: 'P2', medium: 'P3', low: 'P4', info: 'P4' };

// Severity words and numbers from different tools -> info | low | medium | high | critical
export function severityOf(v) {
  if (v === undefined || v === null || v === '') return 'medium';
  const s = String(v).toLowerCase().trim();
  if (/^(p1|sev ?1|critical|crit|emergency|fatal)$/.test(s)) return 'critical';
  if (/^(p2|sev ?2|high|error|major|alert)$/.test(s)) return 'high';
  if (/^(p3|sev ?3|medium|moderate|warn|warning)$/.test(s)) return 'medium';
  if (/^(p4|sev ?4|low|minor)$/.test(s)) return 'low';
  if (/^(p5|info|informational|notice|ok|none)$/.test(s)) return 'info';
  const n = Number(s);
  if (!Number.isNaN(n)) { // CrowdStrike 0-100, Splunk/Defender 1-5 style
    if (n > 10) return n >= 80 ? 'critical' : n >= 60 ? 'high' : n >= 40 ? 'medium' : n >= 20 ? 'low' : 'info';
    return n >= 5 ? 'critical' : n >= 4 ? 'high' : n >= 3 ? 'medium' : n >= 2 ? 'low' : 'info';
  }
  return SEV.find((x) => s.includes(x)) || 'medium';
}
const pick = (...v) => v.find((x) => x !== undefined && x !== null && String(x).trim() !== '');
const str = (v) => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 4000);

// One shape for every platform. Unknown shapes still work: title/severity/host/link are looked for in common places.
export function normaliseAlert(p = {}, hint = '') {
  const src = String(pick(p.source, hint, p.vendor, p.product) || 'webhook').toLowerCase();
  // Splunk webhook alert action: { search_name, sid, results_link, app, owner, result: {...} }
  if (p.search_name && p.result) {
    const r = p.result;
    return { source: 'splunk', external_id: p.sid, title: `${p.search_name}${pick(r.host, r.dest, r.src) ? ` on ${pick(r.host, r.dest, r.src)}` : ''}`, severity: severityOf(pick(r.severity, r.urgency, r.priority, p.severity)), host: pick(r.host, r.dest, r.dvc) || null, user: pick(r.user, r.src_user) || null, link: p.results_link || null, status: 'firing', details: str(r) };
  }
  // Jamf Protect alert: { input: { match: { severity, facts: [{ name }] }, host: { hostname } } }
  if (p.input?.match) {
    const m = p.input.match, h = p.input.host || {};
    return { source: 'jamf-protect', external_id: pick(m.uuid, p.input.eventId) || null, title: `${pick(m.facts?.[0]?.name, m.event?.name, 'Jamf Protect alert')}${h.hostname ? ` on ${h.hostname}` : ''}`, severity: severityOf(m.severity), host: h.hostname || null, user: pick(m.event?.user?.name, h.user) || null, link: null, status: 'firing', details: str(m.facts || m) };
  }
  // CrowdStrike (Falcon Fusion workflow webhook, detection/alert fields)
  if (/crowdstrike|falcon/.test(src) || p.detection_id || p.composite_id) {
    return { source: 'crowdstrike', external_id: pick(p.composite_id, p.detection_id, p.id) || null, title: `${pick(p.display_name, p.name, p.tactic && `${p.tactic}: ${p.technique}`, p.description, 'CrowdStrike detection')}${pick(p.hostname, p.device?.hostname) ? ` on ${pick(p.hostname, p.device?.hostname)}` : ''}`, severity: severityOf(pick(p.severity_name, p.max_severity_displayname, p.severity, p.max_severity)), host: pick(p.hostname, p.device?.hostname) || null, user: pick(p.user_name, p.user) || null, link: pick(p.falcon_host_link, p.link, p.url) || null, status: 'firing', details: str(p.description || p) };
  }
  // Datadog webhook (fields you set in the Datadog webhook payload; the defaults use these names)
  if (/datadog/.test(src) || p.alert_transition || p.event_type === 'security_signal' || p.alert_id) {
    const transition = String(pick(p.alert_transition, p.status, p.transition) || '').toLowerCase();
    return { source: 'datadog', external_id: pick(p.alert_id, p.id, p.aggreg_key) || null, title: pick(p.title, p.event_title, 'Datadog alert'), severity: severityOf(pick(p.severity, p.priority, p.alert_priority, p.alert_type)), host: pick(p.host, p.hostname) || null, user: p.user || null, link: pick(p.link, p.url) || null, status: /recover|resolved|ok/.test(transition) ? 'resolved' : 'firing', details: str(pick(p.text, p.body, p.event_msg, p.message)) };
  }
  // Microsoft Defender / Sentinel (via a Logic App or Power Automate)
  if (/defender|sentinel|microsoft/.test(src) || p.incidentId || p.alertDisplayName) {
    return { source: 'microsoft-defender', external_id: pick(p.incidentId, p.alertId, p.id) || null, title: pick(p.alertDisplayName, p.title, p.incidentName, 'Microsoft Defender alert'), severity: severityOf(pick(p.severity, p.alertSeverity)), host: pick(p.deviceName, p.computerName, p.host) || null, user: pick(p.userPrincipalName, p.accountName, p.user) || null, link: pick(p.incidentUrl, p.alertLink, p.link) || null, status: /resolved|closed/i.test(p.status || '') ? 'resolved' : 'firing', details: str(pick(p.description, p.text, p)) };
  }
  // Generic
  return { source: src, external_id: pick(p.id, p.alert_id, p.event_id, p.uuid) || null, title: pick(p.title, p.name, p.summary, p.rule, p.message, 'Security alert'), severity: severityOf(pick(p.severity, p.priority, p.level)), host: pick(p.host, p.hostname, p.device) || null, user: pick(p.user, p.username, p.account) || null, link: pick(p.link, p.url) || null, status: /recover|resolved|closed|ok/i.test(p.status || '') ? 'resolved' : 'firing', details: str(pick(p.text, p.description, p.details, p.body, p)) };
}

// Slack / Teams / anything: message format chosen by the webhook's host
export function alertMessage(url, a, ticketId) {
  const icon = { critical: '🔴', high: '🟠', medium: '🟡', low: '🔵', info: '⚪' }[a.severity] || '🟡';
  const line = `${icon} ${a.severity.toUpperCase()} security alert from ${a.source}: ${a.title}${ticketId ? ` (ticket ${ticketId})` : ''}`;
  const host = new URL(url).host;
  if (host === 'hooks.slack.com') return { text: `${line}${a.link ? `\n<${a.link}|Open in ${a.source}>` : ''}` };
  if (/logic\.azure\.com|powerplatform|powerautomate|webhook\.office\.com/.test(host)) return { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: { $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4', body: [{ type: 'TextBlock', text: `${icon} ${a.severity.toUpperCase()} security alert`, weight: 'Bolder', size: 'Medium', color: ['critical', 'high'].includes(a.severity) ? 'Attention' : 'Warning' }, { type: 'TextBlock', text: a.title, wrap: true }, { type: 'FactSet', facts: [{ title: 'Source', value: a.source }, { title: 'Host', value: a.host || '-' }, { title: 'User', value: a.user || '-' }, { title: 'Ticket', value: ticketId || '-' }] }], ...(a.link ? { actions: [{ type: 'Action.OpenUrl', title: `Open in ${a.source}`, url: a.link }] } : {}) } }] };
  return { event: 'security.alert', alert: { ...a, details: undefined }, ticket: ticketId || null, text: line, at: now() };
}

export function createAlerts({ env = {}, dataDir, sd, fetchImpl = fetch, log = () => {} }) {
  const file = path.join(dataDir, 'security', 'alerts.json');
  const load = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { alerts: [] });
  const save = (db) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ alerts: db.alerts.slice(-5000) }, null, 2)); };
  const hooks = (env.SECURITY_ALERT_WEBHOOKS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const minNotify = SEV.indexOf(env.SECURITY_NOTIFY_MIN_SEVERITY || 'medium');

  async function notify(a, ticketId, { force = false } = {}) {
    if (!hooks.length || (!force && SEV.indexOf(a.severity) < minNotify)) return [];
    const out = [];
    for (const url of hooks) {
      try { const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(alertMessage(url, a, ticketId)) }); out.push({ host: new URL(url).host, ok: r.ok }); }
      catch (e) { out.push({ host: (() => { try { return new URL(url).host; } catch { return url; } })(), ok: false, error: e.message }); log(`security alert webhook failed: ${e.message}`); }
    }
    return out;
  }

  return {
    // A new alert: store, de-duplicate (same source + id, or same title + host while the ticket is open), ticket, notify.
    async ingest(payload, hint) {
      const a = normaliseAlert(payload, hint);
      const fingerprint = crypto.createHash('sha1').update(`${a.source}|${a.external_id || `${a.title}|${a.host || ''}`}`).digest('hex').slice(0, 16);
      const db = load();
      const prev = db.alerts.slice().reverse().find((x) => x.fingerprint === fingerprint && x.ticket);
      let open = null;
      if (prev) { try { const t = await sd.getTicket(prev.ticket); if (!['resolved', 'closed'].includes(t.status)) open = t; } catch {} }
      if (open) {
        prev.count = (prev.count || 1) + 1; prev.last_seen = now();
        if (a.status === 'resolved') prev.state = 'recovered';
        save(db);
        await sd.addComment(open.id, { body: a.status === 'resolved' ? `${a.source} says this alert has recovered.` : `Fired again (${prev.count} times, last ${prev.last_seen}).`, visibility: 'internal', author: 'security-alerts' });
        return { alert: prev, ticket: open.id, duplicate: true };
      }
      if (a.status === 'resolved') return { alert: a, ignored: 'recovery for an alert with no open ticket' };
      const rec = { id: `SA-${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(2).toString('hex').toUpperCase()}`, fingerprint, ...a, state: 'new', verdict: null, count: 1, received_at: now(), last_seen: now() };
      const t = await sd.createTicket({ type: 'incident', summary: `[Security ${a.severity}] ${a.title}`.slice(0, 200), description: `Security alert ${rec.id} from ${a.source}.\nSeverity: ${a.severity}\nHost: ${a.host || '-'}\nUser: ${a.user || '-'}\nLink: ${a.link || '-'}\n\nDetails:\n${a.details}`.slice(0, 6000), requester: 'security-alerts', priority: PRIORITY[a.severity], category: 'security', channel: 'webhook', meta: { security_alert: rec.id } });
      rec.ticket = t.id;
      db.alerts.push(rec); save(db);
      rec.notified = await notify(rec, t.id);
      return { alert: rec, ticket: t.id, duplicate: false };
    },
    list({ state, since, limit = 50 } = {}) {
      return load().alerts.filter((a) => (!state || a.state === state) && (!since || a.received_at >= since)).slice(-limit).reverse().map(({ details, ...a }) => a);
    },
    get(id) { const a = load().alerts.find((x) => x.id === id || x.ticket === id); if (!a) throw new Error(`No alert ${id}`); return a; },
    // The analyst's verdict. Nothing is changed in the security tools; this is the team's record.
    update({ id, verdict, state, notes }) {
      const db = load(); const a = db.alerts.find((x) => x.id === id || x.ticket === id); if (!a) throw new Error(`No alert ${id}`);
      if (verdict) a.verdict = verdict;
      if (state) a.state = state;
      if (notes) a.notes = [...(a.notes || []), { at: now(), text: notes }];
      a.updated_at = now(); save(db);
      return a;
    },
    async notify({ title, text, severity = 'high', ticket_id, link }) { return notify({ source: 'security team', title: `${title}${text ? ` - ${text}` : ''}`, severity: severityOf(severity), host: null, user: null, link: link || null }, ticket_id, { force: true }); },
    stats() {
      const all = load().alerts, week = new Date(Date.now() - 7 * 864e5).toISOString();
      const recent = all.filter((a) => a.received_at >= week);
      const by = (k) => recent.reduce((m, a) => ({ ...m, [a[k] || 'none']: (m[a[k] || 'none'] || 0) + 1 }), {});
      return { last_7_days: recent.length, by_severity: by('severity'), by_source: by('source'), by_verdict: by('verdict'), open: all.filter((a) => !['closed', 'false_positive'].includes(a.state)).length, noisy: Object.entries(recent.reduce((m, a) => ({ ...m, [a.title]: (m[a.title] || 0) + (a.count || 1) }), {})).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([title, n]) => ({ title, fired: n })) };
    },
  };
}
