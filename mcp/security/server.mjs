#!/usr/bin/env node
// Security MCP server for the Security Analyst, Security Engineer and Head of Security.
// Alerts arrive by webhook (chat gateway: POST /webhook/security) from Datadog, Splunk, CrowdStrike, Jamf Protect,
// Microsoft Defender or anything else; each becomes a ticket and a Slack/Teams message. Vendors' own MCP servers
// (CrowdStrike Falcon, Splunk, Datadog...) plug in alongside this one through config/extra-mcp-servers.json.
// Read-only towards every security tool: no isolating, blocking or changing anything.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createAlerts } from './alerts.mjs';
import { createIntel } from './intel.mjs';
import { postureReview, openSecurityProject } from './posture.mjs';
import { createEndpoints } from '../integrations/endpoints.mjs';
import { createNetwork } from '../network/network.mjs';
import { readJson } from '../integrations/lib.mjs';
import { createLocalBackend } from '../servicedesk/backends/local.mjs';
import { createJiraBackend } from '../servicedesk/backends/jira.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const env = process.env;
const opts = { env, dataDir: env.SERVICEDESK_DATA_DIR || path.join(root, 'data'), configDir: env.VIT_CONFIG_DIR || path.join(root, 'config') };
const sdDirs = { dataDir: opts.dataDir, kbDir: env.SERVICEDESK_KB_DIR || path.join(root, 'kb') };
const sd = env.SERVICEDESK_BACKEND === 'jira' ? createJiraBackend(env, sdDirs) : createLocalBackend(sdDirs);
const alerts = createAlerts({ env, dataDir: opts.dataDir, sd });
const intel = createIntel(opts);
const endpoints = createEndpoints(opts);
const network = createNetwork(opts);

const ok = (d) => ({ content: [{ type: 'text', text: JSON.stringify(d, null, 2) }] });
const wrap = (fn) => async (a) => { try { return ok(await fn(a)); } catch (e) { return { isError: true, content: [{ type: 'text', text: String(e.message || e) }] }; } };
const server = new McpServer({ name: 'security', version: '0.1.0' });
const reg = (name, description, inputSchema, fn) => server.registerTool(name, { description, inputSchema }, wrap(fn));

reg('security_status', 'What the security team can see: alert sources seen this week, Slack/Teams alert channels configured, endpoint and network data (live or simulated), and extra vendor MCP servers.', {}, () => ({
  alerts: alerts.stats(), alert_channels: (env.SECURITY_ALERT_WEBHOOKS || '').split(',').filter(Boolean).map((u) => { try { return new URL(u).host; } catch { return 'invalid'; } }),
  endpoints: endpoints.mode, network: network.mode,
  extra_mcp_servers: Object.entries(readJson(path.join(opts.configDir, 'extra-mcp-servers.json'), { servers: {} }).servers || {}).filter(([, s]) => s.enabled && Object.keys(s.access || {}).concat(s.agents || []).some((a) => /security/.test(a))).map(([k, s]) => ({ name: k, vendor: s.vendor })),
}));
reg('security_alerts', 'List security alerts (newest first), optionally by state: new, investigating, true_positive, false_positive, benign, closed.', { state: z.string().optional(), since: z.string().optional(), limit: z.number().int().max(200).default(50) }, (a) => alerts.list(a));
reg('security_alert', 'One alert with its full details, by alert id (SA-...) or ticket id.', { id: z.string() }, ({ id }) => alerts.get(id));
reg('security_alert_verdict', "Record the analyst's verdict on an alert (the team's record; nothing changes in the security tools).", { id: z.string(), verdict: z.enum(['true_positive', 'false_positive', 'benign', 'needs_more_info']), state: z.enum(['investigating', 'true_positive', 'false_positive', 'benign', 'closed']).optional(), notes: z.string().optional() }, (a) => alerts.update(a));
reg('security_ingest_alert', 'Log an alert by hand (for example one you found in a vendor tool): same as a webhook, creates a ticket and notifies Slack/Teams.', { source: z.string(), title: z.string(), severity: z.string().default('medium'), host: z.string().optional(), user: z.string().optional(), link: z.string().optional(), text: z.string().optional() }, (a) => alerts.ingest(a, a.source));
reg('security_notify', 'Post a message to the security Slack/Teams channels now (for urgent findings or escalations). Never include secrets or personal data beyond what is needed.', { title: z.string(), text: z.string().optional(), severity: z.string().default('high'), ticket_id: z.string().optional(), link: z.string().optional() }, (a) => alerts.notify(a));
reg('security_alert_stats', 'Alert trends for the last 7 days: by severity, source and verdict, and the noisiest rules.', {}, () => alerts.stats());
reg('security_posture_review', 'Security posture of the corporate estate: endpoint security findings (encryption, missing patches, unsupported OS, certificates), network security findings (open/weak Wi-Fi, firewall firmware), noisy detections, and the baseline controls to confirm. Read-only.', {}, () => postureReview({ configDir: opts.configDir, endpoints, network, alerts }));
reg('security_kev', 'New CISA Known Exploited Vulnerabilities in the last N days, marked when they affect a tool in config/security-stack.json, with who would patch it.', { days: z.number().int().min(1).max(60).default(7), only_ours: z.boolean().default(false) }, (a) => intel.kev(a));
reg('security_news', 'Security news from the last N days (NCSC, CISA, MSRC, SANS ISC, BleepingComputer, Krebs, The Record, Okta, Jamf, CrowdStrike; config/security-feeds.json).', { days: z.number().int().min(1).max(31).default(7) }, (a) => intel.news(a));
reg('security_stack', 'The tools this company runs (config/security-stack.json), used to decide which threats matter.', {}, () => intel.stack());
reg('security_project_templates', 'Security checklists: incident, vulnerability, hardening.', {}, () => readJson(path.join(opts.configDir, 'security-project-templates.json'), { templates: {} }).templates);
reg('security_open_project', 'Open (or add to) a security project ticket: a subtask per template step and per item, each with what "checked and passed" means and who usually does it. Re-runs with the same name and template only add new items.', {
  name: z.string().describe('What it is about, e.g. "SA-123 suspicious login", "CVE-2026-1002", "Weekly posture"'),
  template: z.enum(['incident', 'vulnerability', 'hardening']).optional(), title: z.string().optional(), notes: z.string().optional(), related_ticket: z.string().optional(),
  items: z.array(z.object({ key: z.string(), title: z.string(), area: z.string().optional(), detail: z.string().optional(), action: z.string(), pass: z.string().optional(), owner: z.string().optional() })).default([]),
  owner: z.string().default('security-engineer'),
}, (a) => openSecurityProject(sd, { configDir: opts.configDir, ...a }));

await server.connect(new StdioServerTransport());
