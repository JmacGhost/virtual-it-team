import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { providerConfig, matches, parseAgent, runAgent, BUILTINS, chat } from '../scripts/agent-runner.mjs';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';

test('provider settings: Claude stays the default, others need a model and key', () => {
  assert.equal(providerConfig({}).id, 'claude');
  assert.throws(() => providerConfig({ VIT_AI_PROVIDER: 'gemini' }), /VIT_AI_MODEL/);
  assert.throws(() => providerConfig({ VIT_AI_PROVIDER: 'openai', VIT_AI_MODEL: 'm' }), /VIT_AI_API_KEY/);
  assert.throws(() => providerConfig({ VIT_AI_PROVIDER: 'azure-openai', VIT_AI_MODEL: 'm', VIT_AI_API_KEY: 'k' }), /VIT_AI_BASE_URL/);
  assert.throws(() => providerConfig({ VIT_AI_PROVIDER: 'copilot' }), /not known/);
  const g = providerConfig({ VIT_AI_PROVIDER: 'gemini', VIT_AI_MODEL: 'main', VIT_AI_MODEL_FAST: 'fast', VIT_AI_API_KEY: 'k' });
  assert.match(g.base, /generativelanguage\.googleapis\.com\/v1beta\/openai$/);
  assert.deepEqual(g.models, { main: 'main', fast: 'fast', smart: 'main' });
  assert.equal(providerConfig({ VIT_AI_PROVIDER: 'openai-compatible', VIT_AI_MODEL: 'llama', VIT_AI_BASE_URL: 'http://ollama:11434/v1/' }).base, 'http://ollama:11434/v1');
});

test('tool lists are read the way Claude Code reads them', () => {
  assert.ok(matches(['mcp__servicedesk__*'], 'mcp__servicedesk__servicedesk_get_ticket'));
  assert.ok(matches(['mcp__servicedesk'], 'mcp__servicedesk__servicedesk_get_ticket'));
  assert.ok(!matches(['mcp__servicedesk'], 'mcp__servicedesk2__x'));
  assert.ok(!matches(['mcp__servicedesk__servicedesk_get_ticket'], 'mcp__servicedesk__servicedesk_update_ticket'));
  assert.deepEqual(parseAgent('---\nname: x\ntools: Read, Agent\nmodel: haiku\n---\nBody').meta, { name: 'x', tools: 'Read, Agent', model: 'haiku' });
});

test('file tools stay inside the project and never read .env', () => {
  assert.match(BUILTINS.Read.run({ file_path: 'CLAUDE.md', limit: 1 }), /Virtual IT Team/);
  assert.throws(() => BUILTINS.Read.run({ file_path: '.env' }), /off limits/);
  assert.throws(() => BUILTINS.Read.run({ file_path: '../../etc/passwd' }), /inside the project/);
  assert.ok(!BUILTINS.Glob.run({ pattern: '**/.env' }).includes('.env\n'));
});

test('Azure gets its api-key header; busy answers are retried', async () => {
  let calls = 0, headers;
  const fake = async (url, init) => { calls++; headers = init.headers; return calls === 1 ? new Response('busy', { status: 429 }) : Response.json({ choices: [{ message: { content: 'ok' } }] }); };
  const r = await chat({ name: 'Azure OpenAI', base: 'https://x.openai.azure.com/openai/v1', key: 'k', azure: true }, { model: 'm', messages: [] }, fake);
  assert.equal(r.choices[0].message.content, 'ok'); assert.equal(calls, 2); assert.equal(headers['api-key'], 'k');
});

test('an agent works a real ticket through the service desk on another model', { timeout: 60000 }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-runner-'));
  const t = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') }).createTicket({ summary: 'VPN drops every hour', requester: 'maya@acme.test', category: 'network' });
  const seen = [];
  const fake = async (url, init) => {
    const body = JSON.parse(init.body); seen.push(body);
    if (seen.length === 1) return Response.json({ choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'mcp__servicedesk__servicedesk_get_ticket', arguments: JSON.stringify({ id: t.id }) } }] } }] });
    return Response.json({ choices: [{ message: { content: `Read ${t.id}.` } }] });
  };
  const out = await runAgent({ agent: 'help-desk-triage', prompt: `New ticket ${t.id}`, fetchImpl: fake,
    env: { VIT_AI_PROVIDER: 'openai', VIT_AI_MODEL: 'main-model', VIT_AI_MODEL_FAST: 'fast-model', VIT_AI_API_KEY: 'k', SERVICEDESK_DATA_DIR: d, OFFICE_URL: 'http://127.0.0.1:9' } });
  assert.equal(out, `Read ${t.id}.`);
  assert.equal(seen[0].model, 'fast-model'); // triage is a haiku agent
  const names = seen[0].tools.map((x) => x.function.name);
  assert.ok(names.includes('mcp__servicedesk__servicedesk_get_ticket') && names.includes('read_skill') && names.includes('Read'));
  assert.ok(!names.includes('mcp__servicedesk__servicedesk_resolve_ticket'), 'triage only gets the tools on its own list');
  assert.ok(!names.some((n) => n.startsWith('mcp__security__')));
  assert.match(seen[0].messages[0].content, /Help Desk Triage[\s\S]*Team rules/);
  assert.match(seen[1].messages.at(-1).content, /VPN drops every hour/);
});
