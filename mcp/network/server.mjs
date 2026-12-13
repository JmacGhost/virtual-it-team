#!/usr/bin/env node
// Network MCP server: sites, offices and Wi-Fi across UniFi, Meraki, Juniper Mist and Palo Alto (read-only),
// plus network project tickets with check-and-pass subtasks. Vendors' own MCP servers plug in alongside it
// through config/extra-mcp-servers.json.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createNetwork, openNetworkProject } from './network.mjs';
import { readJson } from '../integrations/lib.mjs';
import { createLocalBackend } from '../servicedesk/backends/local.mjs';
import { createJiraBackend } from '../servicedesk/backends/jira.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const env = process.env;
const opts = { env, dataDir: env.SERVICEDESK_DATA_DIR || path.join(root, 'data'), configDir: env.VIT_CONFIG_DIR || path.join(root, 'config') };
const sdDirs = { dataDir: opts.dataDir, kbDir: env.SERVICEDESK_KB_DIR || path.join(root, 'kb') };
const sd = env.SERVICEDESK_BACKEND === 'jira' ? createJiraBackend(env, sdDirs) : createLocalBackend(sdDirs);
const net = createNetwork(opts);

const ok = (d) => ({ content: [{ type: 'text', text: JSON.stringify(d, null, 2) }] });
const wrap = (fn) => async (a) => { try { return ok(await fn(a)); } catch (e) { return { isError: true, content: [{ type: 'text', text: String(e.message || e) }] }; } };
const server = new McpServer({ name: 'network', version: '0.1.0' });
const reg = (name, description, inputSchema, fn) => server.registerTool(name, { description, inputSchema }, wrap(fn));

reg('network_status', 'Which network vendors are connected live (UniFi, Meraki, Juniper Mist, Palo Alto) or simulated, and which extra vendor MCP servers are configured.', {}, () => ({ network: net.mode, extra_mcp_servers: Object.entries(readJson(path.join(opts.configDir, 'extra-mcp-servers.json'), { servers: {} }).servers || {}).filter(([, s]) => s.enabled).map(([k, s]) => ({ name: k, vendor: s.vendor })) }));
reg('network_sites', 'List every site/office with its devices (access points, switches, gateways, firewalls: status, model, firmware) and Wi-Fi networks (SSID, security, guest isolation, VLAN). Read-only.', {}, () => net.sites());
reg('network_site', 'One site or office by name (partial match) with its devices and Wi-Fi.', { name: z.string() }, async ({ name }) => (await net.site(name)) || { error: `No site matching "${name}"` });
reg('network_review', 'Health check of all sites (or one): offline devices, firmware updates, weak or open Wi-Fi, guest Wi-Fi not isolated, shared-password staff Wi-Fi, busy access points. Read-only.', { site: z.string().optional() }, ({ site }) => net.review({ site }));
reg('network_project_templates', 'The network project templates (new site Wi-Fi, Wi-Fi refresh, office move, site-wide Wi-Fi issue, network review) and their steps.', {}, () => readJson(path.join(opts.configDir, 'network-project-templates.json'), { templates: {} }).templates);
reg('network_open_project', 'Open (or add to) a project ticket for a site or office: a subtask per template step, each with what to do and what "checked and passed" means, plus any review findings for that site. Re-running for the same site and template only adds new items. Use template "network-review" with include_review to turn a review into a checklist.', {
  site: z.string().describe('Site or office name, e.g. "London office"'),
  template: z.string().default('new-site-wifi'),
  title: z.string().optional(), notes: z.string().optional().describe('Requirements, contacts, dates, anything the person told you'),
  due: z.string().optional().describe('Target go-live date, YYYY-MM-DD'),
  include_review: z.boolean().default(false).describe('Add this site\'s current review findings as extra subtasks'),
  skip_keys: z.array(z.string()).default([]), owner: z.string().default('infrastructure-engineer'),
}, async ({ site, template, title, notes, due, include_review, skip_keys, owner }) => {
  const findings = include_review ? (await net.review({ site })).findings.filter((f) => !skip_keys.includes(f.key)) : [];
  return openNetworkProject(sd, { configDir: opts.configDir, site, template, title, notes, due, findings, owner });
});

await server.connect(new StdioServerTransport());
