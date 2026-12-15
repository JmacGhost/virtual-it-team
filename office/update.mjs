// Settings > Update & restart: checks GitHub for a newer version of the Virtual IT Team and installs it in place.
// Source: the latest GitHub release of VIT_UPDATE_REPO (default JmacGhost/virtual-it-team), or, when the repo has no
// releases, the version in package.json on VIT_UPDATE_BRANCH (default main).
// From 1.24.0 each release has a built package (virtual-it-team-<version>.tar.gz) and its SHA-256 (.sha256): the
// package is installed only when its SHA-256 matches. Releases without a package fall back to GitHub's source archive.
// Your own things are kept:
//   never touched: .env, data/, node_modules/, .claude/, .mcp.json, .git/, dist/
//   only new files are added: config/ and kb/ (your mappings, connections, KB articles and team brain)
//   kept when you changed them in Settings: CLAUDE.md, agent roles and claude-config/mcp.json
// Every file it replaces is copied to data/update-backups/<old version>-<time>/ first.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SKIP = ['.env', 'data', 'node_modules', '.claude', '.mcp.json', '.git', 'dist'];
const ADD_ONLY = ['config', 'kb'];

const newer = (a, b) => {
  const x = String(a).replace(/^v/, '').split('.').map(Number), y = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

export function createUpdater({ root, env = process.env }) {
  const repo = env.VIT_UPDATE_REPO || 'JmacGhost/virtual-it-team';
  const branch = env.VIT_UPDATE_BRANCH || 'main';
  const current = () => JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const gh = (url) => fetch(url, { headers: { 'user-agent': 'virtual-it-team-updater', accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20000) });
  let running = false;

  async function check() {
    // no releases yet (404), or GitHub's API limit hit (403): fall back to the branch
    const r = await gh(`https://api.github.com/repos/${repo}/releases/latest`).catch(() => ({ ok: false }));
    let latest, tarball, pkg = null, notes = '', url;
    if (r.ok) {
      const j = await r.json();
      latest = j.tag_name.replace(/^v/, '');
      tarball = `https://codeload.github.com/${repo}/tar.gz/refs/tags/${encodeURIComponent(j.tag_name)}`;
      const asset = (name) => (j.assets || []).find((a) => a.name === name)?.browser_download_url;
      const pkgName = `virtual-it-team-${latest}.tar.gz`;
      if (asset(pkgName) && asset(`${pkgName}.sha256`)) pkg = { url: asset(pkgName), sha256Url: asset(`${pkgName}.sha256`) };
      notes = String(j.body || '').slice(0, 2000);
      url = j.html_url;
    } else {
      const p = await gh(`https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/package.json`);
      if (!p.ok) throw new Error(`Could not read ${repo} on GitHub (HTTP ${p.status}).`);
      latest = (await p.json()).version;
      tarball = `https://codeload.github.com/${repo}/tar.gz/refs/heads/${encodeURIComponent(branch)}`;
      url = `https://github.com/${repo}/commits/${branch}`;
    }
    const cur = current();
    return { ok: true, current: cur, latest, available: newer(latest, cur), repo, url, notes, tarball, pkg, verified: Boolean(pkg) };
  }

  // files changed in Settings: each save keeps a backup under data/settings-backups/<time>/<same path>
  function editedInSettings() {
    const dir = path.join(root, 'data', 'settings-backups'), out = new Set();
    if (!fs.existsSync(dir)) return out;
    for (const stamp of fs.readdirSync(dir)) {
      const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); e.isDirectory() ? walk(f) : out.add(path.relative(path.join(dir, stamp), f)); } };
      if (fs.statSync(path.join(dir, stamp)).isDirectory()) walk(path.join(dir, stamp));
    }
    return out;
  }

  async function apply() {
    if (running) return { ok: false, detail: 'An update is already running.' };
    running = true;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-update-'));
    try {
      const c = await check();
      if (!c.available) return { ok: false, detail: `Already on the latest version (${c.current}).` };
      const res = await fetch(c.pkg ? c.pkg.url : c.tarball, { signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}).`);
      const body = Buffer.from(await res.arrayBuffer());
      if (c.pkg) { // the release package must match its published SHA-256, or nothing is installed
        const s = await fetch(c.pkg.sha256Url, { signal: AbortSignal.timeout(20000) });
        if (!s.ok) throw new Error(`Could not read the package's SHA-256 (HTTP ${s.status}). Nothing changed.`);
        const want = (await s.text()).trim().split(/\s+/)[0].toLowerCase();
        const got = crypto.createHash('sha256').update(body).digest('hex');
        if (!/^[0-9a-f]{64}$/.test(want) || want !== got) throw new Error('The downloaded package does not match its published SHA-256, so it was not installed. Nothing changed.');
      }
      fs.writeFileSync(path.join(tmp, 'src.tgz'), body);
      fs.mkdirSync(path.join(tmp, 'src'));
      const t = spawnSync('tar', ['-xzf', path.join(tmp, 'src.tgz'), '-C', path.join(tmp, 'src')], { encoding: 'utf8' });
      if (t.status !== 0) throw new Error('Could not unpack the download: ' + (t.stderr || t.error?.message));
      const [top] = fs.readdirSync(path.join(tmp, 'src'));
      const src = path.join(tmp, 'src', top);
      const ver = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8')).version;
      if (!newer(ver, c.current)) return { ok: false, detail: `The download is version ${ver}, not newer than ${c.current}. Nothing changed.` };

      const edited = editedInSettings();
      const backupDir = path.join(root, 'data', 'update-backups', `${c.current}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
      const oldPkg = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
      const kept = [];
      let changed = 0;
      const copy = (rel) => {
        const from = path.join(src, rel), to = path.join(root, rel);
        if (fs.statSync(from).isDirectory()) { for (const e of fs.readdirSync(from)) copy(path.join(rel, e)); return; }
        const top1 = rel.split(path.sep)[0];
        if (fs.existsSync(to)) {
          if (ADD_ONLY.includes(top1)) return;
          if (edited.has(rel)) { if (!fs.readFileSync(from).equals(fs.readFileSync(to))) kept.push(rel); return; }
          if (fs.readFileSync(from).equals(fs.readFileSync(to))) return;
          fs.mkdirSync(path.dirname(path.join(backupDir, rel)), { recursive: true });
          fs.copyFileSync(to, path.join(backupDir, rel));
        }
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to);
        changed++;
      };
      for (const e of fs.readdirSync(src)) if (!SKIP.includes(e) && !(e.startsWith('.env.') && e !== '.env.example')) copy(e);

      const steps = [];
      const pkg = (s) => JSON.stringify(JSON.parse(s).dependencies || {});
      if (pkg(oldPkg) !== pkg(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))) {
        const n = spawnSync('npm', ['install', '--omit=dev', '--no-fund', '--no-audit'], { cwd: root, encoding: 'utf8', timeout: 600000 });
        steps.push(n.status === 0 ? 'packages updated' : 'npm install had a problem, run it yourself: ' + String(n.stderr || '').slice(-400));
      }
      const i = spawnSync(process.execPath, ['scripts/install-claude-config.mjs'], { cwd: root, encoding: 'utf8', timeout: 120000 });
      steps.push(i.status === 0 ? 'agents reinstalled' : 'reinstalling the agents had a problem: ' + String(i.stderr || i.stdout || '').slice(-400));
      fs.appendFileSync(path.join(root, 'data', 'settings-audit.jsonl'), JSON.stringify({ at: new Date().toISOString(), action: 'update', detail: `${c.current} -> ${ver}`, changed, kept }) + '\n');
      return {
        ok: true, from: c.current, to: ver, changed, kept, backup: path.relative(root, backupDir),
        detail: `Updated ${c.current} → ${ver}${c.pkg ? ', package checked against its SHA-256' : ''} (${changed} files; ${steps.join('; ')}). Your .env, config, data and KB were kept${kept.length ? `, and so were ${kept.length} file(s) you changed in Settings: ${kept.join(', ')}` : ''}. Replaced files are saved in ${path.relative(root, backupDir)}.`,
      };
    } finally {
      running = false;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  return { check, apply, current };
}
