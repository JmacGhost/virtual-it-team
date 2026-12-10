import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentTrouble } from '../scripts/agent-trouble.mjs';
import { providerConfig, matches, parseAgent, runAgent, BUILTINS, chat, listModels, testConnection } from '../scripts/agent-runner.mjs';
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

test('OpenRouter, Kimi and DeepSeek: model lists and a connection test, the key sent only to the provider', async () => {
  const seen = [];
  const fake = async (url, init = {}) => {
    seen.push({ url, auth: init.headers?.authorization, body: init.body && JSON.parse(init.body) });
    if (url.endsWith('/models?supported_parameters=tools')) return new Response(JSON.stringify({ data: [{ id: 'moonshotai/kimi-k2', name: 'Kimi K2' }, { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5' }] }));
    if (url.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'deepseek-chat' }] }));
    if (/bad-model/.test(init.body)) return new Response('{"error":{"message":"no such model"}}', { status: 404 });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
  };
  const or = await listModels({ VIT_AI_PROVIDER: 'openrouter' }, fake); // OpenRouter lists models without a key
  assert.deepEqual(or.map((m) => m.id), ['anthropic/claude-sonnet-5.5', 'moonshotai/kimi-k2']);
  assert.equal(seen[0].url, 'https://openrouter.ai/api/v1/models?supported_parameters=tools');
  assert.equal((await listModels({ VIT_AI_PROVIDER: 'deepseek', VIT_AI_API_KEY: 'dk' }, fake))[0].id, 'deepseek-chat');
  assert.equal(seen[1].auth, 'Bearer dk');
  await assert.rejects(listModels({ VIT_AI_PROVIDER: 'kimi' }, fake), /Moonshot.*API key/);
  assert.deepEqual(await listModels({ VIT_AI_PROVIDER: 'claude' }, fake), []);
  assert.match(await testConnection({ VIT_AI_PROVIDER: 'openrouter', VIT_AI_API_KEY: 'ok', VIT_AI_MODEL: 'anthropic/claude-sonnet-5.5', VIT_AI_MODEL_FAST: 'moonshotai/kimi-k2' }, fake), /OpenRouter answered with anthropic\/claude-sonnet-5\.5 and moonshotai\/kimi-k2/);
  assert.equal(seen.at(-1).url, 'https://openrouter.ai/api/v1/chat/completions');
  await assert.rejects(testConnection({ VIT_AI_PROVIDER: 'kimi', VIT_AI_API_KEY: 'k', VIT_AI_MODEL: 'bad-model' }, fake), /bad-model: Kimi \(Moonshot\) answered 404/);
  assert.equal(providerConfig({ VIT_AI_PROVIDER: 'kimi', VIT_AI_MODEL: 'm', VIT_AI_API_KEY: 'k' }).base, 'https://api.moonshot.ai/v1');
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
    env: { VIT_AI_PROVIDER: 'gemini', VIT_AI_MODEL: 'main-model', VIT_AI_MODEL_FAST: 'fast-model', VIT_AI_API_KEY: 'k', SERVICEDESK_DATA_DIR: d, OFFICE_URL: 'http://127.0.0.1:9' } });
  assert.equal(out, `Read ${t.id}.`);
  assert.equal(seen[0].model, 'fast-model'); // triage is a haiku agent
  const names = seen[0].tools.map((x) => x.function.name);
  assert.ok(names.includes('mcp__servicedesk__servicedesk_get_ticket') && names.includes('read_skill') && names.includes('Read'));
  assert.ok(!names.includes('mcp__servicedesk__servicedesk_resolve_ticket'), 'triage only gets the tools on its own list');
  assert.ok(!names.some((n) => n.startsWith('mcp__security__')));
  assert.match(seen[0].messages[0].content, /Help Desk Triage[\s\S]*Team rules/);
  assert.match(seen[1].messages.at(-1).content, /VPN drops every hour/);
});

test('OpenAI works a ticket through the Responses API, and its reasoning goes back with the tool answer', { timeout: 60000 }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-runner-'));
  const t = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') }).createTicket({ summary: 'VPN drops every hour', requester: 'maya@acme.test', category: 'network' });
  const seen = [], urls = [];
  const thought = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'abc' };
  const call = { type: 'function_call', id: 'fc_1', call_id: 'c1', name: 'mcp__servicedesk__servicedesk_get_ticket', arguments: JSON.stringify({ id: t.id }) };
  const fake = async (url, init) => {
    urls.push(url); seen.push(JSON.parse(init.body));
    if (seen.length === 1) return new Response('{"error":{"message":"Unsupported parameter: reasoning.effort"}}', { status: 400 });
    return Response.json(seen.length === 2 ? { status: 'completed', output: [thought, call] }
      : { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Read ${t.id}.` }] }] });
  };
  const out = await runAgent({ agent: 'help-desk-triage', prompt: `New ticket ${t.id}`, fetchImpl: fake,
    env: { VIT_AI_PROVIDER: 'openai', VIT_AI_MODEL: 'main-model', VIT_AI_MODEL_FAST: 'fast-model', VIT_AI_API_KEY: 'k', SERVICEDESK_DATA_DIR: d, OFFICE_URL: 'http://127.0.0.1:9' } });
  assert.equal(out, `Read ${t.id}.`);
  assert.ok(urls.every((u) => u === 'https://api.openai.com/v1/responses'));
  assert.deepEqual(seen[0].reasoning, { effort: 'low' });
  assert.equal(seen[1].reasoning, undefined); // the model has no effort setting: asked again without it
  assert.equal(seen[1].store, false); assert.equal(seen[1].model, 'fast-model');
  const tool = seen[1].tools.find((x) => x.name === call.name);
  assert.equal(tool.type, 'function'); assert.equal(tool.strict, false); assert.equal(tool.parameters.type, 'object');
  assert.deepEqual(seen[2].input.slice(1, 3), [thought, call]);
  assert.equal(seen[2].input[3].type, 'function_call_output'); assert.equal(seen[2].input[3].call_id, 'c1');
  assert.match(seen[2].input[3].output, /VPN drops every hour/);
});

test('a wrong OpenAI key, no credit or an outage is recognised', () => {
  const kind = (s) => agentTrouble(`[agent-runner] OpenAI (ChatGPT) answered ${s}`)?.kind;
  assert.equal(kind('401: {"error":{"message":"Incorrect API key provided"}}'), 'signin');
  assert.equal(kind('429: {"error":{"message":"You exceeded your current quota"}}'), 'limit');
  assert.equal(kind('503: busy'), 'busy');
  assert.equal(kind('404: {"error":{"message":"The model x does not exist"}}'), undefined);
});
