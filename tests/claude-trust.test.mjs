import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Settings shows whether Claude Code trusts this folder, and senior IT can trust it (only this folder)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-trust-'));
  const before = process.env.CLAUDE_CONFIG_DIR, bin = process.env.CLAUDE_BIN;
  process.env.CLAUDE_CONFIG_DIR = dir;
  process.env.CLAUDE_BIN = path.join(dir, 'no-claude-here'); // the real Claude Code would rewrite its own file
  try {
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ userID: 'x', projects: { '/other': { hasTrustDialogAccepted: false, allowedTools: ['a'] } } }));
    const { createSettings } = await import('../office/settings.mjs');
    const s = createSettings({ root, now: () => new Date('2026-12-15T03:00:00Z') });
    assert.equal(s.view().claudeTrusted, false);
    assert.equal(s.setupView().claudeTrusted, false);
    const r = s.trustClaudeFolder('test');
    assert.equal(r.claudeTrusted, true);
    const j = JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8'));
    assert.equal(j.userID, 'x', 'the rest of Claude Code\'s file is kept');
    assert.deepEqual(j.projects['/other'], { hasTrustDialogAccepted: false, allowedTools: ['a'] }, 'other folders untouched');
    assert.equal(j.projects[fs.realpathSync(root)].hasTrustDialogAccepted, true);
    assert.equal(s.view().claudeTrusted, true);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before;
    if (bin === undefined) delete process.env.CLAUDE_BIN; else process.env.CLAUDE_BIN = bin;
  }
});
