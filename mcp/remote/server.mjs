#!/usr/bin/env node
// Remote support MCP server: helpdesk agents request a remote session on a person's computer for a ticket,
// and once the person accepts, run commands and take screenshots there until they disconnect. With a second
// OK from the person, the agent can also click, type and scroll (remote control, device-helper/drive/).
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

reg('remote_screenshot', 'See the person\'s screen in an open session (on Windows and Linux this needs the helper\'s vit-drive add-on). Returns a picture of what they see right now; the positions you give remote_click and the other control tools are pixels in your latest screenshot.', { session: z.string() }, async (a) => {
  const id = store.queue({ session: a.session, type: 'screenshot' });
  const c = await waitFor(a.session, id, 60);
  const file = c?.status === 'done' && c.image;
  if (file && fs.existsSync(file)) return { content: [{ type: 'image', data: fs.readFileSync(file).toString('base64'), mimeType: file.endsWith('.jpg') ? 'image/jpeg' : 'image/png' }] };
  return c?.output || 'No screenshot came back yet. Check with remote_session_status.';
});

// ---- remote control: the mouse and keyboard, only after the person allows it
const asImage = (c) => (c?.image && fs.existsSync(c.image) ? [{ type: 'image', data: fs.readFileSync(c.image).toString('base64'), mimeType: c.image.endsWith('.jpg') ? 'image/jpeg' : 'image/png' }] : []);
function explain(r) {
  if (r.ok) return `Done: ${r.did}${r.target?.name ? ` (on ${r.target.role || 'element'} "${r.target.name}"${r.target.window ? ` in "${r.target.window}"` : ''})` : ''}.${r.confirmed_by_person ? ' The person saw a countdown first and let it go ahead.' : ''}`;
  if (r.cancelled) return `The person clicked Cancel on the countdown (${r.why}). Nothing was done. Don't try it another way: ask them in a public comment what they'd like.`;
  if (r.refused) return r.note || 'Refused.';
  if (r.paused) return 'Paused: the person used their own mouse or keyboard, so nothing was done. A window on their screen asks whether IT support can carry on; wait for them (check remote_session_status) and say in a public comment what you were about to do.';
  if (r.stopped) return 'The person took back control (Esc twice). Nothing was done. Ask with remote_request_control only if you still need it and say why in a public comment.';
  return `Couldn't do it: ${r.error || JSON.stringify(r)}`;
}
async function control(session, payload, { shot = true } = {}) {
  const id = store.queue({ session, type: 'action', payload: { ...payload, shot } });
  const c = await waitFor(session, id, 90);
  if (c?.status === 'cancelled') return 'The session ended before that ran.';
  if (c?.status !== 'done') return `The computer hasn't done it yet (command ${id}). Check with remote_session_status before trying again.`;
  return { content: [{ type: 'text', text: explain(c.result || {}) }, ...asImage(c)] };
}
const sessionArg = { session: z.string() };
const point = { x: z.number().describe('pixels from the left of your latest screenshot'), y: z.number().describe('pixels from the top of your latest screenshot') };
const shotArg = { screenshot: z.boolean().optional().describe('return a screenshot after it (default true)') };

reg('remote_request_control', 'Ask the person to let you control their mouse and keyboard in an open session (a second OK on top of accepting the session). They see who is asking and why, and click Allow or Deny. Only ask when commands can\'t do the fix (a setting only reachable by clicking, a dialog to answer). While you have control, their own mouse or keyboard pauses you and Esc twice stops you; anything that sends, deletes, pays, signs in, installs or restarts shows them a countdown with Cancel first. Waits up to 4 minutes for their answer (the first time on a Mac, macOS also asks them to allow Accessibility and Input Monitoring for IT Support Helper: the helper waits for that too).', {
  ...sessionArg,
  reason: z.string().max(300).describe('one line the person sees, e.g. "To turn your Dock back on in System Settings"'),
}, async (a) => {
  const id = store.queue({ session: a.session, type: 'control', payload: { reason: a.reason } });
  for (let i = 0; i < 250; i++) {
    const s = store.session(a.session);
    if (s.status !== 'active') return `The session is ${s.status}.`;
    if (s.control !== 'asked') return {
      on: 'The person allowed it: you can use remote_click, remote_type, remote_key, remote_scroll and remote_drag. Take a screenshot first; positions are pixels in your latest screenshot.',
      declined: 'The person declined remote control. Work with commands, or ask them to do the steps.',
      unavailable: `The person didn't decline: remote control couldn't start on their computer. ${s.control_error || ''} Keep the session open, tell them in a public comment exactly what to switch on, and ask again with remote_request_control once they say it's done.`,
    }[s.control] || `Remote control is ${s.control}.`;
    await sleep(1000);
  }
  return `No answer yet (request ${id}). Check with remote_session_status.`;
});

reg('remote_click', 'Click on the person\'s screen (remote control must be allowed). x and y are pixels in your latest screenshot. A click on something risky (Send, Delete, Pay, Install, Restart, a password or sign-in button, or any button in a dialog about those) shows the person a countdown with Cancel first. Returns a fresh screenshot.', {
  ...sessionArg, ...point,
  button: z.enum(['left', 'right', 'middle']).optional(),
  double: z.boolean().optional().describe('double-click'),
  ...shotArg,
}, (a) => control(a.session, { action: a.double ? 'double_click' : a.button === 'right' ? 'right_click' : a.button === 'middle' ? 'middle_click' : 'click', x: a.x, y: a.y }, { shot: a.screenshot !== false }));

reg('remote_type', 'Type text where the person\'s keyboard focus is (click the field first). Never types into password fields: only the person types passwords. Text with a line break presses Return, so the person sees a countdown first. Up to 2000 characters. Everything you type is written on the ticket, so never type secrets.', {
  ...sessionArg,
  text: z.string().min(1).max(2000),
  ...shotArg,
}, (a) => control(a.session, { action: 'type', text: a.text }, { shot: a.screenshot !== false }));

reg('remote_key', 'Press a key or shortcut on the person\'s computer, e.g. "return", "escape", "tab", "cmd+space" (Mac), "ctrl+l". Shortcuts that delete, send, close or quit, and Return or Space on a risky button, show the person a countdown first.', {
  ...sessionArg,
  keys: z.string().max(60).describe('keys joined with +, e.g. "cmd+shift+g"'),
  ...shotArg,
}, (a) => control(a.session, { action: 'key', keys: a.keys }, { shot: a.screenshot !== false }));

reg('remote_scroll', 'Scroll at a point on the person\'s screen. dy is lines down (negative: up); dx is lines right.', {
  ...sessionArg, ...point,
  dy: z.number().int().min(-50).max(50),
  dx: z.number().int().min(-50).max(50).optional(),
  ...shotArg,
}, (a) => control(a.session, { action: 'scroll', x: a.x, y: a.y, dy: a.dy, dx: a.dx || 0 }, { shot: a.screenshot !== false }));

reg('remote_drag', 'Drag from one point to another on the person\'s screen (a slider, a window, a file). Dropping onto something risky (the Bin) asks the person first.', {
  ...sessionArg, ...point,
  to_x: z.number(), to_y: z.number(),
  ...shotArg,
}, (a) => control(a.session, { action: 'drag', x: a.x, y: a.y, to_x: a.to_x, to_y: a.to_y }, { shot: a.screenshot !== false }));

reg('remote_end_session', 'Disconnect from the person\'s computer when you are done (or they ask you to). Add a one-line summary of what you did; it goes on the ticket.', {
  session: z.string(),
  summary: z.string().max(500).optional(),
  agent: z.string().optional(),
}, (a) => store.endSession(a.session, { summary: a.summary, by: a.agent || 'IT support' }));

await server.connect(new StdioServerTransport());
