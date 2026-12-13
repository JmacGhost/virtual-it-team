import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { findTicketWork } from '../mcp/servicedesk/conversation.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('a change goes to senior IT first, and only a person can approve it', async (t) => {
  let Client, StdioClientTransport;
  try {
    ({ Client } = await import('@modelcontextprotocol/sdk/client/index.js'));
    ({ StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js'));
  } catch { return t.skip('MCP SDK not installed (npm install)'); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-cr-'));
  const sd = createLocalBackend({ dataDir: dir, kbDir: path.join(dir, 'kb') });
  const orig = sd.createTicket({ summary: 'Need the VPN on my iPad', requester: 'maya@contoso.com' });

  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(root, 'mcp/servicedesk/server.mjs')], env: { ...process.env, SERVICEDESK_DATA_DIR: dir, OFFICE_URL: 'http://127.0.0.1:9' } }));
  try {
    const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); return { error: !!r.isError, data: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) }; };
    const { data: cr } = await call('servicedesk_change_request', {
      summary: 'Add the VPN profile to Maya\'s iPad', change: 'Scope the iOS VPN profile in Intune to Maya\'s iPad', reason: 'She works from client sites',
      systems: 'Intune, 1 device', risk: 'low', rollback: 'Remove the iPad from the profile scope', related_ticket: orig.id, requested_by: 'infrastructure-engineer',
    });
    assert.equal(cr.type, 'change');
    assert.equal(cr.assignee, 'senior-it');
    assert.equal(cr.approval_needed, true);
    assert.equal(cr.requester, 'maya@contoso.com');
    assert.match(sd.getTicket(orig.id).comments.at(-1).body, new RegExp(`${cr.id} raised for senior IT approval`));

    // agents can't approve, close or hand it away
    for (const patch of [{ approval_needed: false }, { status: 'resolved' }, { assignee: 'help-desk-lead' }]) {
      const r = await call('servicedesk_update_ticket', { id: cr.id, ...patch });
      assert.ok(r.error && /senior IT/.test(r.data), JSON.stringify(patch));
    }
    // and the agents don't triage it as a new user ticket
    const jobs = await findTicketWork(sd, { tickets: [], replies: {} });
    assert.ok(!jobs.some((j) => j.ticket.id === cr.id));

    // a person approves it
    const out = execFileSync('node', [path.join(root, 'scripts/approve-change.mjs'), cr.id, '--by', 'Alex Morgan'], { env: { ...process.env, SERVICEDESK_DATA_DIR: dir, OFFICE_URL: 'http://127.0.0.1:9' } }).toString();
    assert.match(out, /approved by Alex Morgan/);
    const after = sd.getTicket(cr.id);
    assert.equal(after.approval_needed, false);
    assert.equal(after.meta.change.decision, 'approved');
    assert.match(sd.getTicket(orig.id).comments.at(-1).body, /was approved by Alex Morgan/);
  } finally { await client.close(); }
});
