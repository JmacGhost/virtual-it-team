import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { findTicketWork } from '../mcp/servicedesk/conversation.mjs';
import { listLessons, promote } from '../scripts/brain.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function connect(t) {
  let Client, StdioClientTransport;
  try {
    ({ Client } = await import('@modelcontextprotocol/sdk/client/index.js'));
    ({ StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js'));
  } catch { t.skip('MCP SDK not installed (npm install)'); return null; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-handoff-'));
  const kbDir = path.join(dir, 'kb'); fs.mkdirSync(kbDir);
  fs.writeFileSync(path.join(kbDir, 'phishing-what-to-do.md'), '---\ntitle: I clicked a phishing link\n---\nsteps');
  const sd = createLocalBackend({ dataDir: dir, kbDir });
  const client = new Client({ name: 'test', version: '1.0.0' });
  const env = { ...process.env, SERVICEDESK_DATA_DIR: dir, SERVICEDESK_KB_DIR: kbDir, OFFICE_URL: 'http://127.0.0.1:9', DOCS_PUBLISH_URL: '', DOCS_PUBLISH_EMAIL: '', M365_MODE: 'mock' };
  await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(root, 'mcp/servicedesk/server.mjs')], env, cwd: dir }));
  const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); return { error: !!r.isError, data: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) }; };
  return { dir, kbDir, sd, client, call };
}

test('security hands the user side to the help desk; the ticket closes only when both parts are done', async (t) => {
  const c = await connect(t); if (!c) return;
  const { sd, call } = c;
  try {
    const tk = sd.createTicket({ summary: 'Phishing: user entered password on fake sign-in page', requester: 'maya@contoso.com', assignee: 'head-of-security', category: 'security' });
    sd.updateTicket(tk.id, { status: 'in_progress' });
    const h = await call('servicedesk_handoff', { ticket_id: tk.id, from: 'head-of-security', to: 'help-desk-tech', task: 'Help the user sign in again after the approved reset and re-register MFA. Done = user signed in and told how to spot the next one.', user_facing: true });
    assert.equal(h.error, false, h.data);
    const ho = sd.getTicket(h.data.handoff);
    assert.equal(ho.type, 'handoff'); assert.equal(ho.parent, tk.id); assert.equal(ho.assignee, 'help-desk-tech');
    assert.equal(sd.getTicket(tk.id).meta.user_contact, 'help-desk-tech');

    // the user replies on the main ticket: it goes to the Help Desk Tech, not the analyst
    sd.addComment(tk.id, { body: 'What do I do now?', visibility: 'public', author: 'maya@contoso.com' });
    const work = await findTicketWork(sd, { tickets: [], replies: {} });
    const reply = work.find((w) => w.kind === 'reply' && w.ticket.id === tk.id);
    assert.equal(reply.agent, 'help-desk-tech');
    assert.ok(!work.some((w) => w.ticket.id === ho.id), 'handoffs are not triaged');

    await call('servicedesk_document_fix', { ticket_id: tk.id, file_name: 'phishing-what-to-do' });
    const blocked = await call('servicedesk_update_ticket', { id: tk.id, status: 'resolved' });
    assert.ok(blocked.error && /handoffs open/.test(blocked.data), blocked.data);

    const done = await call('servicedesk_handoff_done', { handoff_id: ho.id, by: 'help-desk-tech', outcome: 'User signed in, MFA re-registered, shown how to report phishing.' });
    assert.equal(done.data.back_to, 'head-of-security');
    assert.deepEqual(done.data.open_handoffs, []);
    assert.equal(sd.getTicket(tk.id).meta.user_contact, null);
    assert.ok(sd.getTicket(tk.id).comments.some((x) => /done by help-desk-tech/.test(x.body)));

    const ok = await call('servicedesk_update_ticket', { id: tk.id, status: 'resolved' });
    assert.equal(ok.error, false, ok.data);
  } finally { await c.client.close(); }
});

test('handoffs go any direction, but not to yourself and not on change requests', async (t) => {
  const c = await connect(t); if (!c) return;
  const { sd, call } = c;
  try {
    const tk = sd.createTicket({ summary: 'Weird pop-ups on laptop', requester: 'sam@contoso.com', assignee: 'help-desk-tech' });
    const r = await call('servicedesk_handoff', { ticket_id: tk.id, from: 'help-desk-tech', to: 'head-of-security', task: 'Unknown browser extension installed. Check if it is malicious.' });
    assert.equal(r.error, false);
    assert.ok((await call('servicedesk_handoff', { ticket_id: tk.id, from: 'help-desk-tech', to: 'help-desk-tech', task: 'x' })).error);
    const cr = await call('servicedesk_change_request', { summary: 'x', change: 'x', reason: 'x', systems: 'x', risk: 'low', rollback: 'x', requested_by: 'help-desk-tech' });
    assert.ok((await call('servicedesk_handoff', { ticket_id: cr.data.id, from: 'help-desk-tech', to: 'infrastructure-engineer', task: 'x' })).error);
    // a handoff of a handoff hangs off the same main ticket
    const r2 = await call('servicedesk_handoff', { ticket_id: r.data.handoff, from: 'head-of-security', to: 'infrastructure-engineer', task: 'Check Defender scan on the device.' });
    assert.equal(r2.data.ticket, tk.id);
  } finally { await c.client.close(); }
});

test('the team brain: agents learn, recall, reinforce; a person promotes a lesson into a skill', async (t) => {
  const c = await connect(t); if (!c) return;
  const { sd, call, kbDir, dir } = c;
  try {
    const tk = sd.createTicket({ summary: 'VPN drops every hour', requester: 'li@contoso.com', category: 'network' });
    sd.updateTicket(tk.id, { status: 'resolved', meta: { doc: { link: 'https://kb/vpn' } } });
    const l1 = await call('servicedesk_brain_learn', { title: 'VPN drops hourly: check the Wi-Fi power saving', lesson: 'Turn off Wi-Fi power saving before reinstalling the VPN client.', by: 'infrastructure-engineer', skill: 'network-wifi', tags: ['vpn'], ticket_id: tk.id });
    assert.equal(l1.data.reinforced, false);
    const l2 = await call('servicedesk_brain_learn', { title: 'VPN drops hourly: check the Wi-Fi power saving', lesson: 'Also seen on Macs after sleep.', by: 'help-desk-tech' });
    assert.equal(l2.data.reinforced, true); assert.equal(l2.data.uses, 2);
    assert.ok((await call('servicedesk_brain_learn', { title: 'x', lesson: 'email li@contoso.com', by: 'help-desk-tech' })).error, 'no personal data');

    const rc = await call('servicedesk_brain_recall', { query: 'vpn keeps dropping' });
    assert.equal(rc.data.lessons[0].id, 'vpn-drops-hourly-check-the-wi-fi-power-saving');
    assert.equal(rc.data.past_tickets[0].id, tk.id);

    const skills = path.join(dir, 'skills'); fs.mkdirSync(path.join(skills, 'network-wifi'), { recursive: true });
    fs.writeFileSync(path.join(skills, 'network-wifi', 'SKILL.md'), '---\nname: network-wifi\n---\n# Wi-Fi\n');
    const env = { SERVICEDESK_KB_DIR: kbDir, VIT_SKILL_DIRS: skills };
    assert.equal(listLessons(env)[0].uses, 2);
    promote('vpn-drops-hourly-check-the-wi-fi-power-saving', { by: 'senior-it' }, env);
    const md = fs.readFileSync(path.join(skills, 'network-wifi', 'SKILL.md'), 'utf8');
    assert.match(md, /## Learned on the job[\s\S]*### VPN drops hourly/);
    assert.equal(listLessons(env)[0].status, 'promoted');
    assert.throws(() => promote('vpn-drops-hourly-check-the-wi-fi-power-saving', {}, env), /already/);
  } finally { await c.client.close(); }
});

test('every agent can hand off and use the brain', () => {
  const dir = path.join(root, 'claude-config/dot-claude/agents');
  for (const f of fs.readdirSync(dir)) {
    const s = fs.readFileSync(path.join(dir, f), 'utf8');
    const tools = s.match(/^tools:(.*)$/m)[1];
    for (const n of ['servicedesk_handoff', 'servicedesk_handoff_done', 'servicedesk_brain_recall', 'servicedesk_brain_learn'])
      assert.ok(tools.includes('mcp__servicedesk__*') || tools.includes(`mcp__servicedesk__${n}`), `${f} is missing ${n}`);
    assert.match(s, /## Working together: handoffs and the team brain/, f);
  }
  assert.match(fs.readFileSync(path.join(dir, 'head-of-security.md'), 'utf8'), /hand it to `help-desk-tech`/);
});
