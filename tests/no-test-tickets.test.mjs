import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDemo, demoFor, DEMOS } from '../chat/demo.mjs';
import { createGateway } from '../chat/gateway.mjs';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { findTicketWork } from '../mcp/servicedesk/conversation.mjs';
import { reviewDue } from '../mcp/servicedesk/supervision.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('agents cannot raise test tickets, but real requests about tests are fine', async (t) => {
  let Client, StdioClientTransport;
  try {
    ({ Client } = await import('@modelcontextprotocol/sdk/client/index.js'));
    ({ StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js'));
  } catch { return t.skip('MCP SDK not installed (npm install)'); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-notest-'));
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(root, 'mcp/servicedesk/server.mjs')], cwd: dir, env: { ...process.env, SERVICEDESK_BACKEND: 'local', SERVICEDESK_DATA_DIR: dir, SERVICEDESK_KB_DIR: dir, OFFICE_URL: 'http://127.0.0.1:9' } }));
  try {
    const make = async (summary) => !(await client.callTool({ name: 'servicedesk_create_ticket', arguments: { summary, requester: 'maya@contoso.com' } })).isError;
    for (const s of ['TEST: no sound', '[Test] printer', 'Test ticket', 'Demo - Outlook offline', 'Example request: VPN']) assert.equal(await make(s), false, s);
    for (const s of ['Test server is down', 'Test results page won\'t open', 'Outlook is offline', 'Demo room projector broken']) assert.equal(await make(s), true, s);
  } finally { await client.close(); }
});

const desk = (env = {}) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-demo-'));
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') }), said = [];
  return { d, sd, said, demo: createDemo({ env, sd, record: (m) => said.push(m), stepMs: 1 }) };
};

for (const kind of Object.keys(DEMOS)) test(`demo "${kind}": one ticket, from start to finish`, async () => {
  const { d, sd, said, demo } = desk({ VIT_JIRA_COPY: 'true' });
  const { ticket_id } = await demo.start({ kind, from: 'maya@contoso.com' });
  await demo.finished();
  const all = sd.search({ limit: 100 });
  assert.equal(all.length, 1);
  const t = sd.getTicket(ticket_id);
  assert.equal(t.status, 'closed');
  assert.ok(t.summary.startsWith('[Demo] ') && t.type === 'demo');
  assert.ok(t.meta.demo.steps.every((s) => s.status === 'resolved' && s.approval !== 'asked'), 'every step is finished');
  assert.ok(t.comments.some((c) => /isn't copied/.test(c.body)), 'shows what happens in Jira');
  assert.ok(said.some((m) => m.from === 'user') && said.at(-1).from === 'it');
  const w = await createGateway({ env: {}, sd, dataDir: d }).workflowFor('maya@contoso.com', ticket_id);
  assert.ok(w.stages.every((s) => s.state === 'done'), JSON.stringify(w.stages));
  assert.equal(w.steps.length, t.meta.demo.steps.length);
});

test('demo: a second press makes no second ticket, and the real team never sees it', async () => {
  const { sd, demo } = desk();
  const [a, b] = await Promise.all([demo.start({ kind: 'issue', from: 'maya@contoso.com' }), demo.start({ kind: 'request', from: 'sam@contoso.com' })]);
  assert.deepEqual([a.created, b.created, a.ticket_id === b.ticket_id], [true, false, true]);
  const look = async () => { assert.deepEqual(await findTicketWork(sd, { tickets: [], replies: {} }), []); assert.deepEqual(reviewDue(sd.search({ limit: 100 })).tickets, []); };
  await look(); await demo.finished(); await look();
  assert.equal(sd.search({ limit: 100 }).length, 1);
  await assert.rejects(demo.start({ kind: 'toString', from: 'maya@contoso.com' }), /no such demo/);
});

test('demo: one that a restart cut off is closed, not left open', async () => {
  const { sd, demo } = desk();
  const t = sd.createTicket({ type: 'demo', summary: '[Demo] x', requester: 'maya@contoso.com' }), real = sd.createTicket({ summary: 'Real', requester: 'maya@contoso.com' });
  await demo.tidy();
  assert.equal(sd.getTicket(t.id).status, 'closed');
  assert.equal(sd.getTicket(real.id).status, 'new');
});

test('a page from before the update cannot turn a demo into real work', async () => {
  for (const [k, d] of Object.entries(DEMOS)) assert.equal(demoFor(`new: ${d.text}`), k);
  for (const x of ['', 'Could I get access to Figma please?', 'Outlook keeps saying Working offline']) assert.equal(demoFor(x), null, 'your own words are a real request');
  const { d, sd } = desk();
  const srv = createGateway({ env: { CHAT_PORT: '0', VIT_DEMO_STEP_MS: '1' }, sd, dataDir: d }).listen();
  await new Promise((r) => { if (srv.listening) r(); else srv.once('listening', r); });
  const send = async (text) => (await fetch(`http://127.0.0.1:${srv.address().port}/api/send`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: 'tom@contoso.com', text }) })).json();
  try {
    const a = await send(`new: ${DEMOS.request.text}`), b = await send(`new: ${DEMOS.request.text}`);
    assert.equal(a.ticket_id, b.ticket_id, 'pressed twice: still one');
    assert.deepEqual(sd.search({ limit: 10 }).map((t) => t.type), ['demo']);
    const own = await send('new: My mouse is broken');
    assert.notEqual(sd.getTicket(own.ticket_id).type, 'demo');
  } finally { srv.close(); srv.closeAllConnections?.(); }
});

test('stop demos: what plays stops at once, nothing starts until they are on again, and a restart keeps it', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-stop-')), sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const make = (stepMs) => createDemo({ sd, dataDir: d, stepMs });
  const demo = make(60000), from = 'maya@contoso.com';
  const { ticket_id } = await demo.start({ kind: 'project', from });
  assert.deepEqual(demo.state(), { off: false, playing: true });
  assert.deepEqual(await demo.set(true), { off: true, playing: false }, 'does not wait for the next step');
  assert.equal(sd.getTicket(ticket_id).status, 'closed');
  await assert.rejects(demo.start({ kind: 'issue', from }), /Demos are off/);
  const later = make(1);
  assert.equal(later.state().off, true, 'after a restart');
  await later.set(false);
  await later.start({ kind: 'issue', from }); await later.finished();
  assert.deepEqual(sd.search({ limit: 10 }).map((t) => t.status), ['closed', 'closed']);
});

test('stop demos: an old page cannot start one either, and your own words still reach the team', async () => {
  const { d, sd } = desk();
  const srv = createGateway({ env: { CHAT_PORT: '0' }, sd, dataDir: d }).listen();
  await new Promise((r) => { if (srv.listening) r(); else srv.once('listening', r); });
  const call = async (p, body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${p}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}); return [r.status, await r.json()]; };
  try {
    assert.equal((await call('/api/demos', { off: 'yes' }))[0], 400);
    assert.equal((await call('/api/demos', { off: true }))[1].off, true);
    assert.equal((await call('/api/demos'))[1].off, true);
    assert.equal((await call('/api/demo', { from: 'tom@contoso.com', demo: 'issue' }))[0], 400);
    assert.equal((await call('/api/send', { from: 'tom@contoso.com', text: `new: ${DEMOS.issue.text}` }))[0], 400);
    assert.equal(sd.search({ limit: 10 }).length, 0);
    assert.equal((await call('/api/send', { from: 'tom@contoso.com', text: 'My mouse is broken' }))[0], 200);
    assert.deepEqual(sd.search({ limit: 10 }).map((t) => t.type), ['ticket']);
  } finally { srv.close(); srv.closeAllConnections?.(); }
});
