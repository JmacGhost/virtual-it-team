import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('every agent names its ITIL practices', () => {
  const dir = path.join(root, 'claude-config/dot-claude/agents');
  for (const f of fs.readdirSync(dir)) assert.match(fs.readFileSync(path.join(dir, f), 'utf8'), /## ITIL \(Version 5\)[\s\S]*Your practices: /, f);
});

test('ITIL record types and problem trends', async (t) => {
  let Client, StdioClientTransport;
  try {
    ({ Client } = await import('@modelcontextprotocol/sdk/client/index.js'));
    ({ StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js'));
  } catch { return t.skip('MCP SDK not installed (npm install)'); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-itil-'));
  const sd = createLocalBackend({ dataDir: dir, kbDir: path.join(dir, 'kb') });
  for (const who of ['a', 'b', 'c']) sd.createTicket({ summary: 'VPN keeps dropping', requester: `${who}@contoso.com`, category: 'network' });
  sd.createTicket({ summary: 'Printer jammed', requester: 'd@contoso.com', category: 'device' });
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(root, 'mcp/servicedesk/server.mjs')], env: { ...process.env, SERVICEDESK_DATA_DIR: dir, OFFICE_URL: 'http://127.0.0.1:9' } }));
  try {
    const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); return { error: !!r.isError, data: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) }; };
    const tr = await call('servicedesk_trends', {});
    assert.equal(tr.data.candidates.length, 1);
    assert.equal(tr.data.candidates[0].count, 3);
    assert.equal(tr.data.candidates[0].category, 'network');
    const p = await call('servicedesk_create_ticket', { summary: '[PROBLEM] VPN keeps dropping, 3 incidents in 14 days', requester: 'incident-manager', category: 'network', itil_record: 'problem' });
    assert.equal(p.data.meta.itil, 'problem');
    assert.deepEqual((await call('servicedesk_trends', {})).data.open_problems.map((x) => x.id), [p.data.id]);
    const ke = await call('servicedesk_update_ticket', { id: p.data.id, itil_record: 'known_error' });
    assert.equal(ke.data.meta.itil, 'known_error');
    // a change can only come from a change request, which senior IT reviews
    assert.equal((await call('servicedesk_create_ticket', { summary: 'x', requester: 'a@contoso.com', itil_record: 'change' })).error, true);
    assert.equal((await call('servicedesk_update_ticket', { id: p.data.id, itil_record: 'change' })).error, true);
    const cr = await call('servicedesk_change_request', { summary: 'Raise VPN idle timeout', change: 'VPN idle timeout 5 -> 30 min', reason: 'Problem ' + p.data.id, systems: 'VPN', risk: 'low', rollback: 'Set it back', related_ticket: p.data.id, requested_by: 'incident-manager' });
    assert.equal(cr.data.meta.itil, 'change');
  } finally { await client.close(); }
});
