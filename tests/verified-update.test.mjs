import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createUpdater } from '../office/update.mjs';
import { reportTarget } from '../office/report.mjs';

// an install at 1.0.0, and a 1.1.0 release package (with the packaged Report a problem key) served by a fake GitHub
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-verified-'));
  const root = path.join(dir, 'install');
  fs.mkdirSync(path.join(root, 'office'), { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '1.0.0' }));
  fs.writeFileSync(path.join(root, 'office', 'app.mjs'), 'old\n');
  const pkgSrc = path.join(dir, 'pkg', 'virtual-it-team-1.1.0');
  fs.mkdirSync(path.join(pkgSrc, 'office'), { recursive: true });
  fs.mkdirSync(path.join(pkgSrc, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(pkgSrc, 'package.json'), JSON.stringify({ version: '1.1.0' }));
  fs.writeFileSync(path.join(pkgSrc, 'office', 'app.mjs'), 'new\n');
  fs.writeFileSync(path.join(pkgSrc, 'office', 'report-key.json'), JSON.stringify({ token: 'packaged-key-123' }));
  fs.writeFileSync(path.join(pkgSrc, 'scripts', 'install-claude-config.mjs'), '');
  spawnSync('tar', ['-czf', path.join(dir, 'pkg.tgz'), '-C', path.join(dir, 'pkg'), 'virtual-it-team-1.1.0']);
  const tgz = fs.readFileSync(path.join(dir, 'pkg.tgz'));
  return { root, tgz, sha: crypto.createHash('sha256').update(tgz).digest('hex') };
}

function fakeGitHub({ tgz, sha, assets = true }) {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    const u = String(url);
    if (u.endsWith('/releases/latest')) return new Response(JSON.stringify({
      tag_name: 'v1.1.0', html_url: 'https://github.com/x/y/releases/v1.1.0', body: 'notes',
      assets: assets ? [
        { name: 'virtual-it-team-1.1.0.tar.gz', browser_download_url: 'https://dl/pkg.tgz' },
        { name: 'virtual-it-team-1.1.0.tar.gz.sha256', browser_download_url: 'https://dl/pkg.tgz.sha256' },
      ] : [],
    }));
    if (u === 'https://dl/pkg.tgz') return new Response(tgz);
    if (u === 'https://dl/pkg.tgz.sha256') return new Response(`${sha}  virtual-it-team-1.1.0.tar.gz\n`);
    if (u.startsWith('https://codeload.github.com/')) return new Response(tgz);
    return new Response('not found', { status: 404 });
  };
  return { seen, restore: () => { globalThis.fetch = real; } };
}

test('a release package is installed only after its SHA-256 matches', async () => {
  const s = setup();
  const gh = fakeGitHub(s);
  try {
    const u = createUpdater({ root: s.root, env: {} });
    const c = await u.check();
    assert.equal(c.verified, true);
    const r = await u.apply();
    assert.equal(r.ok, true, r.detail);
    assert.match(r.detail, /SHA-256/);
    assert.ok(gh.seen.includes('https://dl/pkg.tgz') && !gh.seen.some((x) => x.includes('codeload')), 'the package was used, not the source archive');
    assert.equal(fs.readFileSync(path.join(s.root, 'office', 'app.mjs'), 'utf8'), 'new\n');
    assert.equal(reportTarget({}, path.join(s.root, 'office', 'report-key.json')).token, 'packaged-key-123', 'the packaged key is used');
  } finally { gh.restore(); }
});

test('a package that does not match its SHA-256 is refused and nothing changes', async () => {
  const s = setup();
  const gh = fakeGitHub({ ...s, sha: 'a'.repeat(64) });
  try {
    await assert.rejects(createUpdater({ root: s.root, env: {} }).apply(), /does not match its published SHA-256/);
    assert.equal(fs.readFileSync(path.join(s.root, 'office', 'app.mjs'), 'utf8'), 'old\n');
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.root, 'package.json'), 'utf8')).version, '1.0.0');
  } finally { gh.restore(); }
});

test('older releases without a package still update from the source archive', async () => {
  const s = setup();
  const gh = fakeGitHub({ ...s, assets: false });
  try {
    const u = createUpdater({ root: s.root, env: {} });
    assert.equal((await u.check()).verified, false);
    const r = await u.apply();
    assert.equal(r.ok, true, r.detail);
    assert.ok(gh.seen.some((x) => x.startsWith('https://codeload.github.com/')));
  } finally { gh.restore(); }
});

test('the Report a problem key: env wins, then the packaged file; there is no built-in key', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-key-'));
  const f = path.join(dir, 'report-key.json');
  assert.equal(reportTarget({}, f).token, '', 'no file: no key, so nothing is sent');
  assert.equal(reportTarget({}, f).url, '');
  fs.writeFileSync(f, JSON.stringify({ token: 'from-file' }));
  assert.equal(reportTarget({}, f).token, 'from-file');
  assert.equal(reportTarget({ VIT_DEV_REPORT_TOKEN: 'from-env' }, f).token, 'from-env');
});
