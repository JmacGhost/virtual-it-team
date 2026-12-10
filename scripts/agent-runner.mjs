#!/usr/bin/env node
// Runs one agent on a non-Claude-Code model: OpenRouter (one key, many providers' models, Claude included),
// OpenAI (ChatGPT), Gemini, Kimi, DeepSeek, Azure OpenAI, or any OpenAI-compatible server (Ollama, LM Studio, vLLM, a gateway). Claude agents keep running on Claude Code.
//
// It gives the model the same things Claude Code would: the agent's instructions (.claude/agents/<agent>.md),
// the team rules (CLAUDE.md), its skills (read on demand), read-only file tools, the agent's MCP tools and
// nothing else (the agent's `tools:` line, narrowed by --allowed and its access levels), and hand-offs to
// other agents. Activity goes to the office like the Claude Code hooks do.
//
//   node scripts/agent-runner.mjs --agent help-desk-triage --prompt "New ticket HD-1200 ..." [--allowed a,b] [--builtins Read,Grep,Glob,Agent]
//
// .env: VIT_AI_PROVIDER=openrouter|openai|gemini|kimi|deepseek|azure-openai|openai-compatible, VIT_AI_API_KEY, VIT_AI_MODEL,
//       optional VIT_AI_MODEL_FAST (agents marked haiku), VIT_AI_MODEL_SMART (opus), VIT_AI_BASE_URL.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const PROVIDERS = {
  openrouter: { base: 'https://openrouter.ai/api/v1', name: 'OpenRouter' }, // one key; models are named provider/model, e.g. anthropic/claude-sonnet-5.5
  openai: { base: 'https://api.openai.com/v1', name: 'OpenAI (ChatGPT)', responses: true }, // its current models only use tools through the Responses API
  gemini: { base: 'https://generativelanguage.googleapis.com/v1beta/openai', name: 'Google Gemini' },
  kimi: { base: 'https://api.moonshot.ai/v1', name: 'Kimi (Moonshot)' }, // OpenAI-compatible; China accounts: https://api.moonshot.cn/v1
  deepseek: { base: 'https://api.deepseek.com/v1', name: 'DeepSeek' }, // OpenAI-compatible
  'azure-openai': { base: '', name: 'Azure OpenAI', azure: true }, // https://<resource>.openai.azure.com/openai/v1
  'openai-compatible': { base: '', name: 'OpenAI-compatible server' }, // e.g. http://ollama:11434/v1
};

export function providerConfig(env = process.env) {
  const id = String(env.VIT_AI_PROVIDER || 'claude').trim().toLowerCase();
  if (id === 'claude' || id === 'anthropic' || !id) return { id: 'claude' };
  const p = PROVIDERS[id];
  if (!p) throw new Error(`VIT_AI_PROVIDER=${id} is not known. Use claude, ${Object.keys(PROVIDERS).join(', ')}.`);
  const base = String(env.VIT_AI_BASE_URL || p.base).replace(/\/+$/, '');
  if (!base) throw new Error(`${p.name} needs VIT_AI_BASE_URL in .env${p.azure ? ' (https://<resource>.openai.azure.com/openai/v1)' : ' (for example http://localhost:11434/v1)'}.`);
  if (!env.VIT_AI_MODEL) throw new Error(`Set VIT_AI_MODEL in .env to the ${p.name} model${p.azure ? ' deployment' : ''} the agents should use.`);
  if (!env.VIT_AI_API_KEY && id !== 'openai-compatible') throw new Error(`Set VIT_AI_API_KEY in .env (your ${p.name} API key).`);
  return { id, name: p.name, base, azure: !!p.azure, responses: !!p.responses, key: env.VIT_AI_API_KEY || '',
    models: { main: env.VIT_AI_MODEL, fast: env.VIT_AI_MODEL_FAST || env.VIT_AI_MODEL, smart: env.VIT_AI_MODEL_SMART || env.VIT_AI_MODEL } };
}

// The models a provider offers, for the Settings picker: GET <base>/models (the same on every OpenAI-compatible API).
// OpenRouter lists only models that can use tools, since the agents need them.
export async function listModels(env, fetchImpl = fetch) {
  const id = String(env.VIT_AI_PROVIDER || '').trim().toLowerCase(), p = PROVIDERS[id];
  if (!p) return []; // Claude Code picks its own models
  const base = String(env.VIT_AI_BASE_URL || p.base).replace(/\/+$/, '');
  if (!base) throw new Error(`Fill in the base address for ${p.name} first.`);
  const key = env.VIT_AI_API_KEY || '';
  if (!key && id !== 'openrouter' && id !== 'openai-compatible') throw new Error(`Paste your ${p.name} API key first.`);
  const headers = key ? { authorization: `Bearer ${key}`, ...(p.azure ? { 'api-key': key } : {}) } : {};
  const res = await fetchImpl(`${base}/models${id === 'openrouter' ? '?supported_parameters=tools' : ''}`, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${p.name} answered ${res.status} when asked for its models${res.status === 401 || res.status === 403 ? ': check the API key' : ''}`);
  const j = await res.json();
  return (j.data || j.models || []).map((m) => ({ id: String(m.id || m.name || '').replace(/^models\//, ''), name: m.name && m.name !== m.id ? String(m.name) : '' }))
    .filter((m) => m.id).sort((a, b) => a.id.localeCompare(b.id)).slice(0, 2000);
}

// Settings > Test connection: one short request with each model, so a wrong key or model shows before saving.
export async function testConnection(env, fetchImpl = fetch) {
  const cfg = providerConfig(env);
  if (cfg.id === 'claude') throw new Error('Claude runs through Claude Code: test it from the Keys page sign-in instead.');
  const models = [...new Set([cfg.models.main, cfg.models.fast])];
  for (const model of models) {
    try { await conversation({ ...cfg, tries: 0 }, { model, system: 'This is a connection test.', prompt: 'Reply with the word OK.', defs: [], fetchImpl }).next(); }
    catch (e) { throw new Error(`${model}: ${e.message}`); }
  }
  return `${cfg.name} answered with ${models.join(' and ')}.`;
}

// ---- agent definition ----
export function parseAgent(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split('\n')) { const kv = line.match(/^(\w[\w-]*):\s*(.*)$/); if (kv) meta[kv[1]] = kv[2].trim(); }
  return { meta, body: m[2].trim() };
}
const dirOf = (sub) => [path.join(root, '.claude', sub), path.join(root, 'claude-config/dot-claude', sub)].find((d) => fs.existsSync(d));
export function loadAgent(name) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`Bad agent name ${name}`);
  const f = path.join(dirOf('agents'), `${name}.md`);
  if (!fs.existsSync(f)) throw new Error(`No agent called ${name}`);
  const { meta, body } = parseAgent(fs.readFileSync(f, 'utf8'));
  return { name, meta, body, tools: String(meta.tools || '').split(',').map((s) => s.trim()).filter(Boolean) };
}
export function listSkills() {
  const d = dirOf('skills');
  if (!d) return [];
  return fs.readdirSync(d).filter((s) => fs.existsSync(path.join(d, s, 'SKILL.md'))).map((s) => {
    const { meta } = parseAgent(fs.readFileSync(path.join(d, s, 'SKILL.md'), 'utf8'));
    return { name: s, description: meta.description || '' };
  });
}

// "mcp__x__*", "mcp__x" and exact names, the way Claude Code reads a tools list
export function matches(patterns, name) {
  return patterns.some((p) => p === name || (p.endsWith('*') && name.startsWith(p.slice(0, -1))) || (p.startsWith('mcp__') && p.split('__').length === 2 && name.startsWith(p + '__')));
}

// ---- built-in tools: read-only, inside the project, never .env or keys ----
const SECRET = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12)|node_modules|\.git)(\/|$)/;
function safePath(p) {
  const abs = path.resolve(root, String(p || '.'));
  const rel = path.relative(root, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Only files inside the project can be read');
  if (SECRET.test(rel) && !/\.env\.example$/.test(rel)) throw new Error('That file is off limits');
  return abs;
}
function walk(dir, out = [], depth = 0) {
  if (depth > 8 || out.length > 5000) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name), rel = path.relative(root, p);
    if (SECRET.test(rel) || e.name === 'dist') continue;
    if (e.isDirectory()) walk(p, out, depth + 1); else out.push(rel);
  }
  return out;
}
const globRe = (g) => new RegExp('^' + g.split('**/').map((part) => part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '.')).join('(?:.*/)?') + '$');
export const BUILTINS = {
  Read: { description: 'Read a text file in the project (agents, skills, config, kb, docs).', parameters: { type: 'object', properties: { file_path: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' } }, required: ['file_path'] },
    run: ({ file_path, offset = 1, limit = 400 }) => fs.readFileSync(safePath(file_path), 'utf8').split('\n').slice(Math.max(0, offset - 1), offset - 1 + limit).join('\n') },
  Glob: { description: 'Find project files by pattern, e.g. kb/**/*.md', parameters: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] },
    run: ({ pattern }) => walk(root).filter((f) => globRe(pattern).test(f)).slice(0, 200).join('\n') || 'No files' },
  Grep: { description: 'Search project files for a regular expression. Returns file:line: text.', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'] },
    run: ({ pattern, path: p = '.' }) => {
      const re = new RegExp(pattern, 'i'), base = safePath(p), out = [];
      const files = fs.statSync(base).isDirectory() ? walk(base) : [path.relative(root, base)];
      for (const f of files) {
        let text; try { text = fs.readFileSync(path.join(root, f), 'utf8'); } catch { continue; }
        if (text.includes('\u0000')) continue;
        text.split('\n').forEach((l, i) => { if (out.length < 200 && re.test(l)) out.push(`${f}:${i + 1}: ${l.slice(0, 200)}`); });
      }
      return out.join('\n') || 'No matches';
    } },
};

// ---- MCP servers ----
async function startMcp(names, env) {
  const { expand } = await import('./connect.mjs');
  const f = [path.join(root, '.mcp.json'), path.join(root, 'claude-config/mcp.json')].find((x) => fs.existsSync(x));
  const all = JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers || {};
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const clients = {};
  await Promise.all(names.filter((n) => all[n]).map(async (n) => {
    const s = expand(all[n], env);
    let transport;
    if (s.url) {
      const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
      transport = new StreamableHTTPClientTransport(new URL(s.url), { requestInit: { headers: s.headers || {} } });
    } else {
      const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
      transport = new StdioClientTransport({ command: s.command, args: s.args || [], env: { ...process.env, ...env, ...(s.env || {}) }, cwd: root, stderr: 'ignore' });
    }
    const c = new Client({ name: 'vit-agent-runner', version: '1.0.0' });
    try { await c.connect(transport); clients[n] = c; } catch (e) { log(`MCP server ${n} did not start: ${e.message}`); }
  }));
  return clients;
}

// OpenAI-style tool names: letters, digits, _ and -, at most 64
const fnName = (n) => (n.length <= 64 ? n : n.slice(0, 55) + '_' + Math.abs([...n].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)).toString(36).slice(0, 8)).replace(/[^\w-]/g, '_');
const cleanSchema = (s) => { const { $schema, ...rest } = s || { type: 'object', properties: {} }; return rest.type ? rest : { type: 'object', properties: {}, ...rest }; };

const log = (m) => process.stderr.write(`[agent-runner] ${m}\n`);
async function office(agent, status, text) {
  try {
    await fetch(`${process.env.OFFICE_URL || 'http://localhost:4317'}/events`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'agent-runner', type: 'status', agent, status, text: String(text || '').slice(0, 140) }), signal: AbortSignal.timeout(1000) });
  } catch { /* office not running */ }
}

export async function chat(cfg, body, fetchImpl = fetch, endpoint = 'chat/completions') {
  const headers = { 'content-type': 'application/json' };
  if (cfg.key) { headers.authorization = `Bearer ${cfg.key}`; if (cfg.azure) headers['api-key'] = cfg.key; }
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(`${cfg.base}/${endpoint}`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(cfg.tries === 0 ? 60000 : 180000) });
    if (res.ok) return res.json();
    const text = (await res.text()).slice(0, 300);
    if ((res.status === 429 || res.status >= 500) && attempt < (cfg.tries ?? 3)) { await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt)); continue; }
    throw new Error(`${cfg.name} answered ${res.status}: ${text}`);
  }
}

// One agent's conversation with the model, the same for both APIs: next() gives { text, calls: [{ id, name, arguments }] },
// result() adds what a tool answered.
export function conversation(cfg, { model, system, prompt, defs, effort, fetchImpl }) {
  if (!cfg.responses) {
    const messages = [{ role: 'system', content: system }, { role: 'user', content: prompt }];
    const tools = defs.map((d) => ({ type: 'function', function: d }));
    return {
      async next() {
        const res = await chat(cfg, { model, messages, ...(tools.length ? { tools } : {}) }, fetchImpl);
        const msg = res.choices?.[0]?.message;
        if (!msg) throw new Error(`${cfg.name} returned no answer`);
        messages.push({ role: 'assistant', content: msg.content ?? '', ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) });
        return { text: msg.content || '', calls: (msg.tool_calls || []).map((c) => ({ id: c.id, name: c.function?.name, arguments: c.function?.arguments })) };
      },
      result: (id, content) => messages.push({ role: 'tool', tool_call_id: id, content }),
    };
  }
  // OpenAI's Responses API. store: false, so OpenAI doesn't keep the conversation for later calls: everything it
  // answered (its reasoning too) is sent back each time, in the same order.
  const input = [{ role: 'user', content: prompt }];
  const tools = defs.map((d) => ({ type: 'function', ...d, strict: false }));
  let reasoning = /^(low|medium|high)$/.test(effort || '') ? { effort } : null;
  return {
    async next() {
      const ask = () => chat(cfg, { model, instructions: system, input, store: false, ...(tools.length ? { tools } : {}), ...(reasoning ? { reasoning } : {}) }, fetchImpl, 'responses');
      let res;
      try { res = await ask(); } catch (e) {
        if (!reasoning || !/answered 400\b.*reasoning/is.test(e.message)) throw e;
        reasoning = null; // a model without an effort setting
        res = await ask();
      }
      if (res.status === 'failed' || res.status === 'incomplete') throw new Error(`${cfg.name} stopped early: ${res.error?.message || res.incomplete_details?.reason || res.status}`);
      const out = res.output || [];
      if (!out.length) throw new Error(`${cfg.name} returned no answer`);
      input.push(...out);
      return { text: out.filter((o) => o.type === 'message').flatMap((o) => o.content || []).map((c) => c.text || c.refusal || '').join('\n'),
        calls: out.filter((o) => o.type === 'function_call').map((o) => ({ id: o.call_id, name: o.name, arguments: o.arguments })) };
    },
    result: (id, output) => input.push({ type: 'function_call_output', call_id: id, output }),
  };
}

/**
 * Runs an agent to the end and returns its final answer.
 * opts: { agent, prompt, allowed?: string[], builtins?: string[], env?, depth?, fetchImpl?, maxTurns? }
 */
export async function runAgent(opts) {
  const env = { ...process.env, ...(opts.env || {}) };
  const cfg = opts.cfg || providerConfig(env);
  if (cfg.id === 'claude') throw new Error('VIT_AI_PROVIDER is claude: run the agent with Claude Code instead.');
  const agent = loadAgent(opts.agent);
  const builtins = (opts.builtins || ['Read', 'Grep', 'Glob', 'Agent']).filter((b) => matches(agent.tools, b));
  const allowedBy = (n) => !opts.allowed || matches(opts.allowed, n);
  const mcpWanted = [...new Set(agent.tools.filter((t) => t.startsWith('mcp__')).map((t) => t.split('__')[1]))];
  const clients = await startMcp(mcpWanted, env);
  const tools = {}; // function name -> { def, run }
  try {
    for (const b of builtins.filter((x) => x !== 'Agent' && BUILTINS[x])) tools[b] = { def: { name: b, description: BUILTINS[b].description, parameters: BUILTINS[b].parameters }, run: BUILTINS[b].run };
    const skills = listSkills();
    if (skills.length && matches(agent.tools, 'Read')) tools.read_skill = { def: { name: 'read_skill', description: 'Read one of the team skills (step-by-step instructions). Read a skill before doing the work it covers.', parameters: { type: 'object', properties: { name: { type: 'string', enum: skills.map((s) => s.name) } }, required: ['name'] } },
      run: ({ name }) => fs.readFileSync(path.join(dirOf('skills'), name, 'SKILL.md'), 'utf8') };
    if (builtins.includes('Agent') && (opts.depth || 0) < 2) {
      const team = fs.readdirSync(dirOf('agents')).map((f) => f.replace(/\.md$/, '')).filter((a) => a !== agent.name);
      tools.Agent = { def: { name: 'Agent', description: 'Hand a task to another agent on the team and get its report back.', parameters: { type: 'object', properties: { subagent_type: { type: 'string', enum: team }, description: { type: 'string' }, prompt: { type: 'string' } }, required: ['subagent_type', 'prompt'] } },
        run: async ({ subagent_type, prompt, description }) => { await office(subagent_type, 'briefing', description || prompt); const r = await runAgent({ ...opts, agent: subagent_type, prompt, depth: (opts.depth || 0) + 1, cfg }); await office(subagent_type, 'done', 'Reported back'); return r; } };
    }
    for (const [server, c] of Object.entries(clients)) {
      for (const t of (await c.listTools()).tools) {
        const full = `mcp__${server}__${t.name}`;
        if (!matches(agent.tools, full) || !allowedBy(full)) continue;
        const fn = fnName(full);
        tools[fn] = { full, def: { name: fn, description: (t.description || '').slice(0, 1000), parameters: cleanSchema(t.inputSchema) },
          run: async (args) => { const r = await c.callTool({ name: t.name, arguments: args }); return (r.content || []).map((x) => (x.type === 'text' ? x.text : JSON.stringify(x))).join('\n') + (r.isError ? '\n(The tool reported an error.)' : ''); } };
      }
    }

    const rules = fs.existsSync(path.join(root, 'CLAUDE.md')) ? fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8') : '';
    const system = `${agent.body}\n\n# Team rules (CLAUDE.md)\n${rules}\n\n` +
      (skills.length && tools.read_skill ? `# Skills\nWhen the instructions mention a skill, call read_skill first. Skills: ${skills.map((s) => `${s.name} (${s.description.slice(0, 120)})`).join('; ')}\n\n` : '') +
      `# How to work\nUse only the tools you have. Never invent ticket ids, people or results. When you are done, reply with a short summary for the person who asked. Today is ${new Date().toISOString().slice(0, 10)}.`;
    const model = /haiku/i.test(agent.meta.model || '') ? cfg.models.fast : /opus/i.test(agent.meta.model || '') ? cfg.models.smart : cfg.models.main;
    const talk = conversation(cfg, { model, system, prompt: opts.prompt, defs: Object.values(tools).map((t) => t.def), effort: agent.meta.effort, fetchImpl: opts.fetchImpl });
    await office(agent.name, 'working', opts.prompt);
    const maxTurns = opts.maxTurns || Number(env.VIT_AI_MAX_TURNS || 40);
    for (let turn = 0; turn < maxTurns; turn++) {
      const { text, calls } = await talk.next();
      if (!calls.length) { await office(agent.name, 'idle', 'Finished'); return text.trim(); }
      for (const call of calls) {
        const t = tools[call.name];
        let out;
        try {
          if (!t) throw new Error(`No tool called ${call.name}. You can use: ${Object.keys(tools).join(', ')}`);
          const args = call.arguments ? JSON.parse(call.arguments) : {};
          await office(agent.name, 'working', (t.full || call.name).replace(/^mcp__\w+?__/, '').replace(/_/g, ' '));
          out = String(await t.run(args));
        } catch (e) { out = `Error: ${e.message}`; }
        talk.result(call.id, out.length > 30000 ? out.slice(0, 30000) + '\n…(cut)' : out);
      }
    }
    throw new Error(`${agent.name} did not finish in ${maxTurns} steps`);
  } finally {
    await Promise.all(Object.values(clients).map((c) => c.close().catch(() => {})));
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const a = process.argv.slice(2), get = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const list = (v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
  runAgent({ agent: get('--agent'), prompt: get('--prompt'), allowed: list(get('--allowed')), builtins: list(get('--builtins')) })
    .then((out) => { process.stdout.write(out + '\n'); process.exit(0); })
    .catch((e) => { log(e.message); process.exit(1); });
}
