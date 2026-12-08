import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createJsm, READ, WRITE } from '../mcp/jsm/jsm.mjs';
import { addServer } from '../scripts/connect.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEYS = { ATLASSIAN_SITE: 'https://acme.atlassian.net/jira', ATLASSIAN_EMAIL: 'me@acme.example', ATLASSIAN_API_TOKEN: 'tok-secret' };
const tenant = async (u) => ({ ok: u === 'https://acme.atlassian.net/_edge/tenant_info', json: async () => ({ cloudId: 'cloud-1' }) });

// a pretend Atlassian: two pages of tools, including ones the agents must never get
async function atlassian(names) {
  const calls = [], [a, b] = InMemoryTransport.createLinkedPair();
  const s = new Server({ name: 'atlassian', version: '2' }, { capabilities: { tools: {} } });
  const tool = (name) => ({ name, inputSchema: { type: 'object', properties: { cloudId: { type: 'string' }, q: { type: 'string' } }, required: ['cloudId', 'q'] } });
  s.setRequestHandler(ListToolsRequestSchema, async ({ params }) => (params?.cursor ? { tools: names.slice(3).map(tool) } : { tools: names.slice(0, 3).map(tool), nextCursor: '2' }));
  s.setRequestHandler(CallToolRequestSchema, async ({ params }) => { calls.push(params); return { content: [{ type: 'text', text: 'ok' }] }; });
  await s.connect(a);
  return { calls, transport: b };
}

test('Jira Service Management: only the safe tools are passed on, from every page', async (t) => {
  const bad = ['discover', 'executeRead', 'executeWrite', 'executeDestructive', 'decideJsmRequestApproval', 'approveJsmRequestResolverPlans', 'updateJsmOpsAlert'];
  const { calls, transport } = await atlassian([...bad, ...READ, ...WRITE]);
  const j = createJsm({ env: KEYS, fetchImpl: tenant, transport }); t.after(() => j.close());
  assert.deepEqual((await j.tools()).map((x) => x.name), [...READ, ...WRITE]);
  for (const n of bad) await assert.rejects(j.call(n, { q: 'x' }), /given by people/);
  assert.equal(calls.length, 0);
});

test('Jira Service Management: the site is fixed, and agents neither see nor choose it', async (t) => {
  const { calls, transport } = await atlassian(['getJsmRequest']);
  const j = createJsm({ env: KEYS, fetchImpl: tenant, transport }); t.after(() => j.close());
  const [tool] = await j.tools();
  assert.deepEqual([Object.keys(tool.inputSchema.properties), tool.inputSchema.required], [['q'], ['q']]);
  await j.call('getJsmRequest', { q: 'IT-1', cloudId: 'someone-elses-site' });
  assert.deepEqual(calls[0].arguments, { q: 'IT-1', cloudId: 'cloud-1' });
  const s = await j.status();
  assert.equal(s.site, 'acme.atlassian.net'); assert.ok(s.not_available.includes('searchJsmRequests')); assert.match(s.note, /scope/);
  assert.ok(!JSON.stringify(s).includes('tok-secret'));
  await assert.rejects(j.call('createJsmRequest', {}), /missing a scope/);
});

test('Jira Service Management: wrong addresses never get the token', async () => {
  const never = async () => assert.fail('nothing should be called');
  await assert.rejects(createJsm({ env: { ...KEYS, ATLASSIAN_SITE: 'evil.example' }, fetchImpl: never }).tools(), /yourcompany\.atlassian\.net/);
  await assert.rejects(createJsm({ env: { ...KEYS, ATLASSIAN_SITE: 'nope.atlassian.net' }, fetchImpl: tenant }).tools(), /no Atlassian site/);
});

test('Jira Service Management: starts without keys, says what is missing, is off by default, and nobody can change things yet', async (t) => {
  const s = JSON.parse(fs.readFileSync(path.join(root, 'config/extra-mcp-servers.json'), 'utf8')).servers.jsm;
  assert.equal(s.enabled, false);
  assert.deepEqual(s.tools, { viewer: ['jsm_status', ...READ], editor: WRITE, lead: [] });
  assert.ok(Object.values(s.access).every((l) => l === 'viewer'));
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, s.args[0])], env: { PATH: process.env.PATH } })); t.after(() => c.close());
  assert.deepEqual((await c.listTools()).tools.map((x) => x.name), ['jsm_status']);
  assert.deepEqual(JSON.parse((await c.callTool({ name: 'jsm_status', arguments: {} })).content[0].text).missing_keys, ['ATLASSIAN_SITE', 'ATLASSIAN_API_TOKEN']);
});

test('a server added by web address really sends its key', () => {
  const ctx = { roles: [{ id: 'r', name: 'R', agents: ['a'], connections: [] }], extras: { servers: {} } }, base = { name: 'x', url: 'https://x.example/mcp', roles: ['r'], keys: [{ key: 'X_KEY', value: 'v' }] };
  assert.equal(addServer(base, ctx).server.headers.Authorization, 'Bearer ${X_KEY:-}');
  assert.deepEqual(addServer({ ...base, oauth: true }, ctx).server.headers, {});
  assert.deepEqual(addServer({ ...base, header: { name: 'x-api-key', value: '${X_KEY}' } }, ctx).server.headers, { 'x-api-key': '${X_KEY}' });
});
