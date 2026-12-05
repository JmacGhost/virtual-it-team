#!/usr/bin/env node
// Remote support MCP server: help desk agents request a remote session on a person's computer for a ticket,
// and once the person accepts, run commands and take screenshots there until they disconnect.
// Levels are set under Settings > Access (Viewer: see computers and sessions; Editor: request and run sessions).
import fs from 'node:fs';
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
const store = createDeviceStore({ dataDir, env, log: ticketLog({ env, dataDir, kbDir: env.SERVICEDESK_KB_DIR || path.join(root, 'kb') }) });

const text = (d) => ({ content: [{ type: 'text', text: typeof d === 'string' ? d : JSON.stringify(d, null, 2) }] });
const wrap = (fn) => async (a) => { try { const r = await fn(a); return r?.content ? r : text(r); } catch (e) { return { isError: true, content: [{ type: 'text', text: String(e.message || e) }] }; } };
const server = new McpServer({ name: 'remote', version: '1.0.0' });
const reg = (name, description, inputSchema, fn) => server.registerTool(name, { description, inputSchema }, wrap(fn));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// waits for the computer to send back a command's result (it checks in every few seconds while a session is open)
async function waitFor(session, id, seconds) {
  for (let i = 0; i < seconds; i++) {
    const c = store.command(session, id);
    if (c && ['done', 'cancelled'].includes(c.status)) return c;
    await sleep(1000);
  }
  return store.command(session, id);
}

reg('remote_devices', 'List the computers that can take a remote session (the remote support helper is installed). Filter by the person\'s email to find theirs.', { user: z.string().optional() }, (a) => store.list(a));

reg('remote_request_session', 'Ask to connect to a person\'s computer for a ticket. They see "IT support wants to connect to your computer" and must click Accept. Use when the person asks for a remote session, or when you offer one and they agree. Tell them in a public comment that the request is coming.', {
  device: z.string().describe('computer id from remote_devices'),
  ticket: z.string().describe('the ticket this is for'),
  reason: z.string().max(300).optional().describe('one line the person sees, e.g. "To fix Excel not opening your file"'),
  agent: z.string().optional().describe('your agent name, shown to the person and on the ticket'),
}, (a) => store.requestSession({ ...a, by: a.agent || 'IT support' }));

reg('remote_session_status', 'Check a remote session: requested, asked (waiting for the person), active (connected, with the time it ends), declined, ended or expired, and the commands run so far.', { session: z.string() }, (a) => store.session(a.session));

reg('remote_run', 'Run a command on the person\'s computer in an open session, as the signed-in person (not admin). macOS: zsh/bash. Windows: PowerShell. Waits up to 2 minutes and returns the output and exit code. The person can see the session is open and every command is written on the ticket. Never read or copy personal files beyond what the fix needs, never change security settings, and never ask for passwords.', {
  session: z.string(),
  command: z.string().max(4000),
}, async (a) => {
  const id = store.queue({ session: a.session, type: 'command', command: a.command });
  const c = await waitFor(a.session, id, 150);
  if (c?.status === 'done') return { exit: c.exit, output: c.output };
  if (c?.status === 'cancelled') return 'The session ended before the command ran.';
  return `Still running or the computer hasn't picked it up yet (command ${id}). Check with remote_session_status.`;
});

reg('remote_screenshot', 'See the person\'s screen in an open session. Returns a picture of what they see right now.', { session: z.string() }, async (a) => {
  const id = store.queue({ session: a.session, type: 'screenshot' });
  const c = await waitFor(a.session, id, 60);
  const s = store.session(a.session);
  const file = c?.status === 'done' && path.join(dataDir, 'remote-screens', `${s.id}-${id}.png`);
  if (file && fs.existsSync(file)) return { content: [{ type: 'image', data: fs.readFileSync(file).toString('base64'), mimeType: 'image/png' }] };
  return c?.output || 'No screenshot came back yet. Check with remote_session_status.';
});

reg('remote_end_session', 'Disconnect from the person\'s computer when you are done (or they ask you to). Add a one-line summary of what you did; it goes on the ticket.', {
  session: z.string(),
  summary: z.string().max(500).optional(),
  agent: z.string().optional(),
}, (a) => store.endSession(a.session, { summary: a.summary, by: a.agent || 'IT support' }));

await server.connect(new StdioServerTransport());
