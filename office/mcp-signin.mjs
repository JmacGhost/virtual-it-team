// Browser sign-in for MCP servers that log in with OAuth (Confluence, Notion, Google...), from the office page.
// The sign-in belongs to Claude Code, because the agents run in Claude Code: the office runs
// `claude mcp login <name>` in a pseudo-terminal (it refuses to run without one), shows the sign-in link,
// and passes the redirect address back if the browser can't reach this computer. The office never sees the token.
//
// probe() asks Claude Code which of those servers are signed in, and their tool names: it starts
// `claude -p` with only those servers, reads its start-up line (which lists the servers and tools) and stops
// it there, before any question goes to the AI.
import { spawn } from 'node:child_process';

const BIN = () => process.env.CLAUDE_BIN || 'claude';
const strip = (t) => String(t).replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '').replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '');
const SAFE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

// Claude Code needs a terminal for its sign-in: python's pty on macOS (its `script` needs a real terminal
// on stdin), util-linux `script` on Linux and in Docker
function inTerminal(args, opts) {
  if (process.platform === 'darwin') return spawn('/usr/bin/python3', ['-I', '-c', 'import pty,sys; sys.exit(pty.spawn(sys.argv[1:]) >> 8)', BIN(), ...args], opts);
  return spawn('script', ['-qfec', [BIN(), ...args].join(' '), '/dev/null'], opts);
}

export function createMcpSignin({ root }) {
  const runs = new Map(); // name -> { child, url, state, detail, out }
  let cache = { at: 0, key: '', result: null };

  const view = (name) => { const r = runs.get(name); return r ? { name, state: r.state, url: r.url, detail: r.detail } : { name, state: 'idle', url: '', detail: '' }; };

  return {
    start(name) {
      if (!SAFE.test(name || '')) throw new Error('Unknown server');
      const old = runs.get(name);
      if (old?.child && old.child.exitCode === null) { try { old.child.kill('SIGKILL'); } catch {} }
      const child = inTerminal(['mcp', 'login', name], { cwd: root, env: { ...process.env, TERM: 'xterm-256color' }, stdio: ['pipe', 'pipe', 'pipe'] });
      const r = { child, url: '', state: 'starting', detail: 'Starting the sign-in…', out: '' };
      runs.set(name, r);
      const on = (d) => {
        r.out = (r.out + d).slice(-20000);
        const t = strip(r.out);
        if (!r.url) { const m = t.match(/https:\/\/\S+authorize\S*/) || t.match(/visit:\s*(https:\/\/\S+)/); if (m) { r.url = (m[1] || m[0]).trim(); r.state = 'waiting'; r.detail = 'Sign in on the page that opened. If it says the page can\'t be reached, copy that page\'s address and paste it below.'; } }
        if (/success|authenticated|signed in/i.test(t.slice(-400)) && !/couldn't|failed|error/i.test(t.slice(-400))) { r.state = 'done'; r.detail = 'Signed in.'; }
      };
      child.stdout.on('data', on); child.stderr.on('data', on);
      child.on('error', (err) => { r.state = 'failed'; r.detail = /ENOENT/.test(err.message) ? 'Claude Code isn\'t installed where the office runs.' : err.message; });
      child.on('close', (code) => {
        cache.at = 0;
        if (r.state === 'done') return;
        const tail = strip(r.out).split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' ').slice(0, 240);
        if (code === 0) { r.state = 'done'; r.detail = 'Signed in.'; } else { r.state = 'failed'; r.detail = tail || 'The sign-in stopped before it finished.'; }
      });
      setTimeout(() => { if (r.child.exitCode === null && r.state !== 'done') { try { r.child.kill('SIGKILL'); } catch {} r.state = 'failed'; r.detail = 'The sign-in timed out after 10 minutes. Press Sign in to try again.'; } }, 10 * 60e3);
      return view(name);
    },
    // the address the browser ended on (http://localhost:…/callback?code=…), for when it couldn't reach this computer
    paste(name, address) {
      const r = runs.get(name);
      const a = String(address || '').trim();
      if (!r || r.state !== 'waiting') throw new Error('Press Sign in first.');
      if (!/^https?:\/\/\S+$/.test(a) || a.length > 4000) throw new Error('Paste the whole address from the browser, starting with http.');
      r.child.stdin.write(a + '\r');
      r.state = 'checking'; r.detail = 'Checking…';
      return view(name);
    },
    status: view,

    // { servers: { name: 'connected' | 'needs-auth' | 'failed' | ... }, tools: { name: [toolName...] } }
    async probe(servers) {
      const names = Object.keys(servers).filter((n) => SAFE.test(n)).sort();
      if (!names.length) return { servers: {}, tools: {} };
      const key = JSON.stringify(names.map((n) => [n, servers[n]]));
      if (cache.key === key && Date.now() - cache.at < 60e3 && cache.result) return cache.result;
      const cfg = JSON.stringify({ mcpServers: Object.fromEntries(names.map((n) => [n, servers[n]])) });
      const result = await new Promise((resolve) => {
        let c;
        try { c = spawn(BIN(), ['-p', 'OK', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--mcp-config', cfg, '--max-turns', '1', '--model', 'haiku'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }); }
        catch (err) { return resolve({ error: err.message }); }
        let buf = '', done = false;
        const finish = (v) => { if (done) return; done = true; try { c.kill('SIGKILL'); } catch {} resolve(v); };
        c.stdout.on('data', (d) => {
          buf += d;
          let i;
          while (!done && (i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 1);
            let j; try { j = JSON.parse(line); } catch { continue; }
            if (j.type !== 'system' || j.subtype !== 'init') continue;
            const status = Object.fromEntries((j.mcp_servers || []).map((s) => [s.name, s.status]));
            const tools = Object.fromEntries(names.map((n) => [n, (j.tools || []).filter((t) => t.startsWith(`mcp__${n}__`)).map((t) => t.slice(`mcp__${n}__`.length))]));
            finish({ servers: status, tools });
          }
        });
        c.on('error', (err) => finish({ error: /ENOENT/.test(err.message) ? 'Claude Code isn\'t installed where the office runs.' : err.message }));
        c.on('close', () => finish({ error: 'Claude Code stopped before it listed the servers.' }));
        setTimeout(() => finish({ error: 'Claude Code took too long to answer.' }), 45000);
      });
      if (!result.error) cache = { at: Date.now(), key, result };
      return result;
    },
  };
}
