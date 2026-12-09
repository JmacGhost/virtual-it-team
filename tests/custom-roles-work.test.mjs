import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { findTicketWork } from '../mcp/servicedesk/conversation.mjs';
import { customAgents } from '../mcp/servicedesk/agents.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('a role of your own takes handoffs and replies like the standard ones', async (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-roles-')), dir = path.join(d, 'agents'); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'sysadmin.md'), '---\nname: sysadmin\ncustom: true\n---\nServers');
  fs.writeFileSync(path.join(dir, 'other.md'), '---\nname: other\n---\ncustom: true in the text does not count');
  assert.deepEqual(customAgents(dir), ['sysadmin']);
  process.env.VIT_AGENTS_DIR = dir;
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const a = sd.createTicket({ summary: 'Backup?', requester: 'maya@contoso.com', assignee: 'sysadmin' });
  sd.updateTicket(a.id, { status: 'waiting_on_user' }); sd.addComment(a.id, { body: 'Yes', visibility: 'public', author: 'user:maya@contoso.com' });
  try {
    assert.equal((await findTicketWork(sd, { tickets: [a.id], replies: {} }))[0].agent, 'sysadmin');
    let Client, StdioClientTransport;
    try {
      ({ Client } = await import('@modelcontextprotocol/sdk/client/index.js'));
      ({ StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js'));
    } catch { return t.skip('MCP SDK not installed (npm install)'); }
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(root, 'mcp/servicedesk/server.mjs')], cwd: d, env: { ...process.env, SERVICEDESK_BACKEND: 'local', SERVICEDESK_DATA_DIR: d, SERVICEDESK_KB_DIR: d, OFFICE_URL: 'http://127.0.0.1:9' } }));
    try {
      const hand = async (to) => { try { return !(await client.callTool({ name: 'servicedesk_handoff', arguments: { ticket_id: a.id, from: 'help-desk-lead', to, task: 'Check the backups' } })).isError; } catch { return false; } };
      assert.equal(await hand('sysadmin'), true); assert.equal(await hand('other'), false); assert.equal(await hand('nobody'), false);
      assert.equal(sd.search({ limit: 10 }).find((x) => x.type === 'handoff').assignee, 'sysadmin');
    } finally { await client.close(); }
  } finally { delete process.env.VIT_AGENTS_DIR; }
});
