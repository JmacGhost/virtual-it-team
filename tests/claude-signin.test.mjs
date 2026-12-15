import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Sign in with Claude starts Claude\'s own sign-in (with SSO) and sees when it is done', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-signin-'));
  const bin = path.join(dir, 'claude'), flag = path.join(dir, 'in'), args = path.join(dir, 'args');
  fs.writeFileSync(bin, `#!/bin/sh
if [ "$1 $2" = "auth status" ]; then if [ -f "${flag}" ]; then echo '{"loggedIn":true,"email":"sam@acme.test","orgName":"Acme"}'; else echo '{"loggedIn":false}'; fi; exit 0; fi
if [ "$1 $2" = "auth logout" ]; then rm -f "${flag}"; exit 0; fi
if [ "$1 $2" = "auth login" ]; then echo "$@" > "${args}"; echo "If the browser didn't open, visit: https://claude.ai/oauth/authorize?x=1"; sleep 0.3; touch "${flag}"; sleep 20; fi
`, { mode: 0o755 });
  const before = process.env.CLAUDE_BIN; process.env.CLAUDE_BIN = bin;
  try {
    const { createSettings } = await import('../office/settings.mjs');
    const s = createSettings({ root, now: () => new Date('2026-12-13T12:00:00Z') });
    assert.equal(s.claudeSignInStatus().loggedIn, false);
    assert.throws(() => s.claudeSignIn({ email: 'not an email' }), /doesn't look right/);
    assert.equal(s.claudeSignIn({ sso: true, email: 'sam@acme.test' }, 'test').running, true);
    await new Promise((r) => setTimeout(r, 1000));
    const st = s.claudeSignInStatus();
    assert.equal(st.loggedIn, true);
    assert.equal(st.account, 'sam@acme.test');
    assert.match(st.url, /^https:\/\/claude\.ai\//);
    assert.equal(fs.readFileSync(args, 'utf8').trim(), 'auth login --claudeai --sso --email sam@acme.test');
    const out = s.claudeSignOut('test');
    assert.equal(out.signedOut, true);
    assert.equal(out.loggedIn, false);
  } finally { process.env.CLAUDE_BIN = before; if (before === undefined) delete process.env.CLAUDE_BIN; }
});

test('Sign in with Claude on a server: the code from the sign-in page is passed to the waiting sign-in', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-signin-code-'));
  const bin = path.join(dir, 'claude'), flag = path.join(dir, 'in'), got = path.join(dir, 'code');
  fs.writeFileSync(bin, `#!/bin/sh
if [ "$1 $2" = "auth status" ]; then if [ -f "${flag}" ]; then echo '{"loggedIn":true,"email":"sam@acme.test"}'; else echo '{"loggedIn":false}'; fi; exit 0; fi
if [ "$1 $2" = "auth logout" ]; then rm -f "${flag}"; exit 0; fi
if [ "$1 $2" = "auth login" ]; then echo "visit: https://claude.ai/oauth/authorize?x=1"; printf "Paste code here if prompted > "; read c; echo "$c" > "${got}"; touch "${flag}"; fi
`, { mode: 0o755 });
  const before = process.env.CLAUDE_BIN; process.env.CLAUDE_BIN = bin;
  try {
    const { createSettings } = await import('../office/settings.mjs');
    const s = createSettings({ root, now: () => new Date('2026-12-15T02:30:00Z') });
    assert.throws(() => s.claudeSignInCode('abc'), /No sign-in is waiting/);
    s.claudeSignIn({}, 'test');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(s.claudeSignInStatus().loggedIn, false, 'waiting for the code');
    assert.throws(() => s.claudeSignInCode('two words'), /exactly as the sign-in page/);
    s.claudeSignInCode('  Ab12-cd#state34  ', 'test');
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(fs.readFileSync(got, 'utf8').trim(), 'Ab12-cd#state34');
    assert.equal(s.claudeSignInStatus().loggedIn, true);
    s.claudeSignOut('test');
  } finally { process.env.CLAUDE_BIN = before; if (before === undefined) delete process.env.CLAUDE_BIN; }
});
