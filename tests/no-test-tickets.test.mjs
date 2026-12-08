import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

test('the example buttons in the chat fill in a message and never send it', () => {
  const js = fs.readFileSync(path.join(root, 'office/public/office3d.js'), 'utf8');
  assert.match(js, /text\.value = DEMOS\[/);
  assert.doesNotMatch(js, /requestSubmit/);
});
