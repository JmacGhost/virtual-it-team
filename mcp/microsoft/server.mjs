#!/usr/bin/env node
// Microsoft (Entra) MCP server: look up people and groups, and change groups once senior IT approved it.
// Switch it on under Settings > Tools and add its three keys under Settings > Keys. Levels are set under Settings > Access
// (Viewer: look things up; Editor: also ask for a change and carry out an approved one).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createLocalBackend } from '../servicedesk/backends/local.mjs';
import { createJiraBackend } from '../servicedesk/backends/jira.mjs';
import { createApps } from '../integrations/apps.mjs';
import { createHr } from '../integrations/lib.mjs';
import { createNaming } from '../integrations/naming.mjs';
import { createEntra } from './entra.mjs';
import { createChanges } from './changes.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const env = process.env;
const dataDir = env.SERVICEDESK_DATA_DIR || path.join(root, 'data'), configDir = env.VIT_CONFIG_DIR || path.join(root, 'config');
const dirs = { dataDir, kbDir: env.SERVICEDESK_KB_DIR || path.join(root, 'kb') };
const sd = env.SERVICEDESK_BACKEND === 'jira' ? createJiraBackend(env, dirs) : createLocalBackend(dirs);
const entra = createEntra({ env });
const { raiseChange, finish } = createApps({ env, dataDir, configDir, sd, hr: createHr({ env, dataDir }) });
const changes = createChanges({ dataDir, entra, naming: createNaming(env, configDir), sd, raiseChange, finish });

const wrap = (fn) => async (a) => { try { return { content: [{ type: 'text', text: JSON.stringify(await fn(a), null, 2) }] }; } catch (e) { return { isError: true, content: [{ type: 'text', text: String(e.message || e) }] }; } };
const server = new McpServer({ name: 'microsoft', version: '1.0.0' });
const reg = (name, description, inputSchema, fn) => server.registerTool(name, { description, inputSchema }, wrap(fn));
const short = (g) => ({ name: g.displayName, id: g.id, description: g.description || null, created: g.createdDateTime });

reg('ms_status', 'Is the real Microsoft Entra connection working, and what is it allowed to do? Run this first if anything fails.', {}, () => entra.status());
reg('ms_find_user', 'Find one person in the real Microsoft Entra by email, sign-in name or exact full name. Read-only.', { who: z.string() }, async ({ who }) => (await entra.findUser(who)) || { found: false, note: `${who} isn't in Entra. People in the virtual company's HR list usually aren't.` });
reg('ms_find_groups', 'List groups in the real Microsoft Entra, optionally only names that start with some text. Read-only.', { starts_with: z.string().optional() }, async ({ starts_with }) => (await entra.searchGroups(starts_with)).map(short));
reg('ms_group_members', 'Who is in a group in the real Microsoft Entra. Read-only.', { group: z.string().describe('Exact group name') }, async ({ group }) => { const g = await entra.findGroup(group); return g ? { ...short(g), ...(await entra.members(g.id)) } : { found: false }; });
reg('ms_request_change', 'Ask senior IT to approve one change in the real Microsoft Entra: create or delete a group, or add or remove one person. Checks it is possible first. Nothing changes until they approve and you run ms_apply_change. For an app people will request, use app_propose and app_create_group instead.', {
  ticket_id: z.string(), action: z.enum(['create_group', 'add_member', 'remove_member', 'delete_group']), group: z.string().describe('Exact group name. A new group follows naming_rules'),
  person: z.string().optional().describe('add_member / remove_member: their email or sign-in name in Entra'), owner: z.string().optional().describe('create_group: who owns the group in Entra (optional)'),
  description: z.string().optional().describe('create_group: what the group is for'), reason: z.string(),
}, (a) => changes.request(a));
reg('ms_apply_change', 'Carry out a Microsoft change senior IT approved, exactly as written on the change request. Refuses anything not approved. Safe to run twice.', { change_id: z.string() }, (a) => changes.apply(a));

await server.connect(new StdioServerTransport());
