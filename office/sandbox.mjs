// Sandbox mode, like Shadow Manager's: VIT_SANDBOX_DAYS=10 makes this copy wipe itself every 10 days and start
// fresh with the demo company. A test copy people can try everything on without touching the real team.
//
// Wiped: tickets, chat, the live feed's clear mark, AI use, remote-support devices and sessions, the listener's and
// supervisor's memory, Jira copies, the simulated HR and systems (seeded again), outbox and logs.
// Kept: sign-in accounts (data/sso.json and the login in .env), the session key, Settings (.env, data/settings-*,
// config/), the setup wizard's progress, update backups and the knowledge base (kb/).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const WIPED = [
  'tickets.json', 'chat', 'office-cleared.json', 'ai-usage.json', 'devices.json', 'listener-state.json', 'listener-jobs.json',
  'supervision-state.json', 'jira-copy.json', 'kb-links.json', 'app-register.json', 'outbox', 'hr', 'mock', 'assets.json',
  'listener.log', 'listen.log', 'office.log', 'start-all.log',
];
const DAY = 24 * 3600e3;

export function createSandbox({ root, env = process.env, now = () => Date.now(), log = () => {}, seed } = {}) {
  const dataDir = path.join(root, 'data');
  const file = path.join(dataDir, 'sandbox.json');
  const days = () => { const n = Number(env.VIT_SANDBOX_DAYS || 0); return Number.isFinite(n) && n > 0 ? n : 0; };
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  const write = (s) => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(s, null, 2)); };
  const runSeed = seed || (() => spawnSync(process.execPath, [path.join(root, 'scripts/seed.mjs')], { cwd: root, stdio: 'ignore', timeout: 60000 }));

  // the first time a copy runs as a sandbox, the clock starts
  function info() {
    const d = days();
    if (!d) return null;
    const s = read();
    if (!s.next_wipe) { s.next_wipe = new Date(now() + d * DAY).toISOString(); write(s); }
    return { days: d, next_wipe: s.next_wipe, last_wipe: s.last_wipe || null, wipes: s.wipes || 0 };
  }

  function wipe(by = 'schedule') {
    const d = days();
    if (!d) throw new Error('Not a sandbox (VIT_SANDBOX_DAYS is not set)');
    for (const rel of WIPED) fs.rmSync(path.join(dataDir, rel), { recursive: true, force: true });
    runSeed();
    const s = read();
    const at = new Date(now()).toISOString();
    write({ next_wipe: new Date(now() + d * DAY).toISOString(), last_wipe: at, last_by: by, wipes: (s.wipes || 0) + 1 });
    log(`Sandbox wiped (${by}); next wipe ${new Date(now() + d * DAY).toISOString().slice(0, 10)}`);
    return info();
  }

  const due = () => { const i = info(); return !!i && now() >= Date.parse(i.next_wipe); };
  // check now and then every 10 minutes; onWiped lets the office restart so the listener starts fresh too
  function start({ onWiped = () => {}, every = 10 * 60e3 } = {}) {
    if (!days()) return null;
    const check = () => { try { if (due()) { wipe('schedule'); onWiped(); } } catch (e) { log(`sandbox wipe failed: ${e.message}`); } };
    check();
    const t = setInterval(check, every);
    t.unref?.();
    return t;
  }
  return { info, wipe, due, start };
}
