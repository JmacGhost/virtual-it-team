#!/usr/bin/env node
// Device helper MCP server: agents see enrolled devices and the approved fixes, and (Editor level)
// queue one of those fixes on a person's device for a ticket. Levels are set under Settings > Access.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createDeviceStore } from './store.mjs';
import { ticketLog } from './ticket-log.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const env = process.env;
const dataDir = env.SERVICEDESK_DATA_DIR || path.join(root, 'data');
const store = createDeviceStore({ dataDir, configDir: env.VIT_CONFIG_DIR || path.join(root, 'config'), env, log: ticketLog({ env, dataDir, kbDir: env.SERVICEDESK_KB_DIR || path.join(root, 'kb') }) });

const ok = (d) => ({ content: [{ type: 'text', text: JSON.stringify(d, null, 2) }] });
const wrap = (fn) => async (a) => { try { return ok(await fn(a)); } catch (e) { return { isError: true, content: [{ type: 'text', text: String(e.message || e) }] }; } };
const server = new McpServer({ name: 'devices', version: '0.1.0' });
const reg = (name, description, inputSchema, fn) => server.registerTool(name, { description, inputSchema }, wrap(fn));

reg('devices_list', 'List devices with the device helper installed. Filter by the person\'s email to find their laptop.', { user: z.string().optional() }, (a) => store.list(a));
reg('devices_fixes', 'List the approved fixes the device helper can run, which platforms each works on, and whether it is switched on. These are the only things it can do.', {}, () => store.fixes());
reg('devices_job', 'Check a device fix you queued: queued, sent (waiting for the person to say yes), declined, done, failed or expired, with the output.', { job: z.string() }, (a) => store.job(a.job));
reg('devices_run_fix', 'Queue one approved fix (from devices_fixes) on a person\'s device for a ticket. The person sees a pop-up and must say yes; the request and the result are written on the ticket. Never a free command.', {
  device: z.string().describe('device id from devices_list'),
  fix: z.string().describe('fix id from devices_fixes'),
  ticket: z.string().describe('the ticket this is for'),
  reason: z.string().max(300).optional().describe('one line the person sees on the pop-up'),
  agent: z.string().optional().describe('your agent name, for the ticket log'),
}, (a) => store.runFix({ ...a, by: a.agent || 'agent' }));

await server.connect(new StdioServerTransport());
