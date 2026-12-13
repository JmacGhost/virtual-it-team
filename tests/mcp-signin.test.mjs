import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// A copy of the repo's config in a temp folder, with Confluence quick-added, and a fake claude whose "mcp get" answer we control.
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-mcp-signin-'));
  for (const f of ['config', 'claude-config', 'office', 'scripts', 'mcp', 'package.json']) fs.cpSync(path.join(root, f), path.join(dir, f), { recursive: true, filter: (src) => !/node_modules|\.test\./.test(src) });
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.env'), 'VIT_COMPANY_DOMAIN=acme.test\n');
  const bin = path.join(dir, 'claude'), status = path.join(dir, 'status.txt'), args = path.join(dir, 'args');
  fs.writeFileSync(status, 'confluence:\n  Scope: Project config\n  Status: ⚠ Needs authentication\n  Type: http\n');
  fs.writeFileSync(bin, `#!/bin/sh
if [ "$1 $2" = "auth status" ]; then echo '{"loggedIn":false}'; exit 0; fi
if [ "$1 $2" = "mcp get" ]; then cat "${status}"; exit 0; fi
if [ "$1 $2" = "mcp login" ]; then echo "$@" > "${args}"; echo "Opening https://mcp.atlassian.com/v2/authorize?x=1 in your browser"; sleep 0.3; printf 'confluence:\\n  Status: ✓ Connected\\n' > "${status}"; exit 0; fi
`, { mode: 0o755 });
  return { dir, args };
}

test('a browser sign-in MCP server shows its state, signs in from the office, and lists its built-in tools meanwhile', async () => {
  const { dir, args } = fixture();
  const before = process.env.CLAUDE_BIN; process.env.CLAUDE_BIN = path.join(dir, 'claude');
  try {
    const { createSettings } = await import('../office/settings.mjs');
    const s = createSettings({ root: dir, now: () => new Date('2026-12-13T12:00:00Z') });
    const added = s.addQuickServer('confluence', 'test');
    assert.equal(added.name, 'confluence');
    await new Promise((r) => setTimeout(r, 300)); // the add looks its tools up in the background: unreachable, so the built-in list is used
    const v = s.view();
    const conf = v.added.find((a) => a.name === 'confluence');
    assert.ok(conf, 'added servers stay on the Keys page');
    assert.equal(conf.oauth, true);
    assert.deepEqual(conf.needs, []);
    assert.ok(v.toolApps.servers.find((x) => x.name === 'confluence')?.known > 0, 'its tools come from the quick add\'s own list when the office can\'t reach it');
    assert.equal(v.setup?.docs?.catalogue?.find?.((c) => c.id === 'confluence')?.name ?? 'confluence', 'confluence');

    let st = await s.mcpSignInStatus('confluence');
    assert.equal(st.state, 'signin');
    assert.equal(st.detail, 'Needs sign-in');
    const started = await s.mcpSignIn('confluence', 'test');
    assert.equal(started.started, true);
    await new Promise((r) => setTimeout(r, 900));
    assert.equal(fs.readFileSync(args, 'utf8').trim(), 'mcp login confluence');
    st = await s.mcpSignInStatus('confluence');
    assert.equal(st.running, false);
    assert.equal(st.state, 'ok');
    assert.equal((await s.mcpServersStatus()).servers.confluence.state, 'ok');
    assert.throws(() => s.mcpSignIn('nope'), /No added MCP server/);
  } finally { process.env.CLAUDE_BIN = before; if (before === undefined) delete process.env.CLAUDE_BIN; }
});

test('Choose tools for a browser sign-in server lists its built-in reads and writes when the office can\'t reach it', async () => {
  const { dir } = fixture();
  const before = process.env.CLAUDE_BIN; process.env.CLAUDE_BIN = path.join(dir, 'claude');
  try {
    const { createSettings } = await import('../office/settings.mjs');
    const s = createSettings({ root: dir, now: () => new Date('2026-12-13T12:00:00Z') });
    s.addQuickServer('confluence', 'test');
    const r = await s.serverTools('confluence');
    assert.equal(r.builtIn, true);
    const names = r.tools.map((t) => t.name);
    assert.ok(names.includes('createConfluencePage') && names.includes('updateConfluencePage'), 'write tools can be chosen');
    assert.ok(names.includes('searchConfluenceUsingCql'));
    assert.equal(r.tools.find((t) => t.name === 'searchConfluenceUsingCql').reads, true);
    assert.equal(r.tools.find((t) => t.name === 'createConfluencePage').reads, false);
    // whatever was saved read-only earlier stays visible next to the full list
    s.setServerTools('confluence', { searchConfluenceUsingCql: 'viewer' }, 'test');
    const r2 = await s.serverTools('confluence');
    assert.equal(r2.tools.find((t) => t.name === 'createConfluencePage').level, 'none');
    assert.equal(r2.tools.find((t) => t.name === 'searchConfluenceUsingCql').level, 'viewer');
  } finally { process.env.CLAUDE_BIN = before; if (before === undefined) delete process.env.CLAUDE_BIN; }
});
