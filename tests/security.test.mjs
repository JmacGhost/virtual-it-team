import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createAlerts, normaliseAlert, severityOf, alertMessage } from '../mcp/security/alerts.mjs';
import { createIntel } from '../mcp/security/intel.mjs';
import { postureReview, openSecurityProject } from '../mcp/security/posture.mjs';
import { createEndpoints } from '../mcp/integrations/endpoints.mjs';
import { createNetwork } from '../mcp/network/network.mjs';
import { createGateway } from '../chat/gateway.mjs';
import { findTicketWork } from '../mcp/servicedesk/conversation.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configDir = path.join(root, 'config');
const offline = async () => { throw new Error('offline'); };
function setup(env = {}, fetchImpl = offline) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-sec-'));
  fs.mkdirSync(path.join(d, 'mock'), { recursive: true });
  for (const f of ['endpoints.json', 'feeds.json', 'network.json', 'security.json']) fs.copyFileSync(path.join(root, 'data-examples/mock', f), path.join(d, 'mock', f));
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  return { d, sd, alerts: createAlerts({ env, dataDir: d, sd, fetchImpl }) };
}

test('alerts from each platform are understood', () => {
  assert.equal(severityOf('P1'), 'critical'); assert.equal(severityOf(85), 'critical'); assert.equal(severityOf('4'), 'high'); assert.equal(severityOf('Warning'), 'medium');
  const sp = normaliseAlert({ search_name: 'Brute force', sid: 'scheduler_1', results_link: 'https://splunk/x', result: { host: 'web01', user: 'maya', severity: 'high' } });
  assert.deepEqual([sp.source, sp.severity, sp.host, sp.title], ['splunk', 'high', 'web01', 'Brute force on web01']);
  const jp = normaliseAlert({ input: { match: { severity: 2, facts: [{ name: 'Infostealer behaviour' }] }, host: { hostname: 'JLEE-MBP' } } });
  assert.deepEqual([jp.source, jp.host, jp.title], ['jamf-protect', 'JLEE-MBP', 'Infostealer behaviour on JLEE-MBP']);
  const cs = normaliseAlert({ composite_id: 'c1', display_name: 'Credential theft', severity_name: 'Critical', hostname: 'FIN-DESK-07' }, 'crowdstrike');
  assert.deepEqual([cs.source, cs.severity], ['crowdstrike', 'critical']);
  const dd = normaliseAlert({ source: 'datadog', alert_id: '9', title: 'Impossible travel for maya', priority: 'P2', alert_transition: 'Recovered' });
  assert.deepEqual([dd.source, dd.severity, dd.status], ['datadog', 'high', 'resolved']);
  const gen = normaliseAlert({ title: 'Odd thing', level: 'low' });
  assert.deepEqual([gen.source, gen.severity], ['webhook', 'low']);
  assert.ok(alertMessage('https://hooks.slack.com/services/x', cs, 'HD-1').text.includes('CRITICAL'));
  assert.equal(alertMessage('https://prod-1.westeurope.logic.azure.com/workflows/x', cs, 'HD-1').attachments[0].contentType, 'application/vnd.microsoft.card.adaptive');
});

test('an alert becomes one ticket for triage and one Slack/Teams message; repeats and recoveries comment instead', async () => {
  const posts = [];
  const { sd, alerts } = setup({ SECURITY_ALERT_WEBHOOKS: 'https://hooks.slack.com/services/T/B/x,https://prod.logic.azure.com/wf' }, async (url, o) => { posts.push([url, JSON.parse(o.body)]); return { ok: true }; });
  const r = await alerts.ingest({ source: 'datadog', alert_id: '42', title: 'Impossible travel for maya', priority: 'P1', host: 'okta' });
  const t = sd.getTicket(r.ticket);
  assert.deepEqual([t.priority, t.category, t.requester, t.status], ['P1', 'security', 'security-alerts', 'new']);
  assert.equal(posts.length, 2);
  const work = await findTicketWork(sd, { tickets: [], replies: {} });
  assert.ok(work.some((w) => w.ticket?.id === r.ticket), 'triage picks it up');
  const again = await alerts.ingest({ source: 'datadog', alert_id: '42', title: 'Impossible travel for maya', priority: 'P1' });
  assert.equal(again.duplicate, true); assert.equal(again.ticket, r.ticket);
  await alerts.ingest({ source: 'datadog', alert_id: '42', title: 'x', alert_transition: 'Recovered' });
  assert.equal(sd.getTicket(r.ticket).comments.length, 2);
  assert.equal(posts.length, 2, 'repeats are not re-announced');
  await alerts.ingest({ title: 'Low thing', severity: 'low' });
  assert.equal(posts.length, 2, 'below the notify threshold');
  alerts.update({ id: r.alert.id, verdict: 'true_positive', state: 'true_positive', notes: 'no travel' });
  assert.equal(alerts.get(r.ticket).verdict, 'true_positive');
  assert.equal(alerts.stats().last_7_days, 2);
});

test('gateway: POST /webhook/security needs the secret from outside, accepts batches', async () => {
  const { d, sd } = setup();
  const gw = createGateway({ env: { SECURITY_WEBHOOK_SECRET: 's3cret' }, sd, dataDir: d, fetchImpl: async () => ({ ok: true }) });
  const srv = gw.listen(0, '127.0.0.1');
  try {
    await new Promise((r) => srv.once('listening', r));
    const port = srv.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/webhook/security/crowdstrike?key=s3cret`, { method: 'POST', body: JSON.stringify([{ composite_id: 'a', display_name: 'Malware', severity_name: 'High', hostname: 'H1' }, { composite_id: 'b', display_name: 'Ransomware', severity_name: 'Critical', hostname: 'H2' }]) });
    const j = await res.json();
    assert.equal(j.received, 2);
    assert.ok(j.results.every((x) => /^HD-/.test(x.ticket)));
    assert.equal(sd.getTicket(j.results[1].ticket).priority, 'P1');
  } finally { srv.close(); }
});

test('threat intel: KEV matched to our stack; posture review pulls endpoint and network security findings', async () => {
  const { d, sd, alerts } = setup();
  const intel = createIntel({ dataDir: d, configDir, fetchImpl: offline });
  const k = await intel.kev({ days: 7 });
  assert.equal(k.source, 'simulated');
  assert.equal(k.total_new, 4);
  assert.deepEqual(k.vulnerabilities.filter((v) => v.affects_us).map((v) => v.cve).sort(), ['CVE-2026-1001', 'CVE-2026-1002', 'CVE-2026-1004']);
  assert.equal(k.vulnerabilities.find((v) => v.cve === 'CVE-2026-1002').owner, 'infrastructure-engineer');
  const n = await intel.news({ days: 7 });
  assert.ok(n.news.some((x) => x.vendor === 'NCSC (UK)'));
  const p = await postureReview({ configDir, alerts, endpoints: createEndpoints({ env: {}, dataDir: d, configDir, fetchImpl: offline }), network: createNetwork({ env: {}, dataDir: d, configDir }) });
  const keys = p.findings.map((f) => f.key);
  assert.ok(keys.includes('ep:enc:dev-4') && keys.includes('net:open:meraki-manchester:Printers') && keys.includes('net:firmware:panos-fw-ldn:10.2.9'));
  assert.ok(p.baseline_controls.length >= 8);
  const proj = await openSecurityProject(sd, { configDir, name: 'Security posture', template: 'hardening', items: p.findings });
  assert.equal(proj.added, 1 + p.findings.length);
  assert.equal((await openSecurityProject(sd, { configDir, name: 'Security posture', template: 'hardening', items: p.findings })).added, 0);
  const inc = await openSecurityProject(sd, { configDir, name: 'SA-1 malware', template: 'incident' });
  assert.equal(sd.getTicket(inc.project).priority, 'P1');
  assert.equal(sd.listSubtasks(inc.project).length, 7);
});
