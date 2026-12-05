// Device helper: enrolled devices, the approved fixes, and the jobs agents queue for them.
// The helper on each device calls out to the office (no inbound ports), picks up one job at a time,
// asks the person first, runs the fixed script for that fix id, and sends back the result.
// A job carries only a fix id from config/device-fixes.json: never a command.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const PLATFORMS = ['mac', 'windows'];
const JOB_TTL_MS = 30 * 60e3; // a job not picked up in 30 minutes expires
const CONSENT_TTL_MS = 15 * 60e3; // the person has 15 minutes to answer the pop-up
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const clean = (s, n = 120) => String(s ?? '').replace(/[^\w .@:+()\-/]/g, '').slice(0, n);

export function createDeviceStore({ dataDir, configDir, env = process.env, log = () => {}, now = () => Date.now() }) {
  const file = path.join(dataDir, 'devices.json');
  const fixesFile = path.join(configDir, 'device-fixes.json');
  const load = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { devices: {}, jobs: [] });
  const save = (db) => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(db, null, 2)); fs.renameSync(file + '.tmp', file); };
  const iso = (t = now()) => new Date(t).toISOString();
  const fixes = () => JSON.parse(fs.readFileSync(fixesFile, 'utf8')).fixes || {};
  const publicDevice = (d) => ({ id: d.id, name: d.name, user: d.user, platform: d.platform, enrolled_at: d.enrolled_at, last_seen: d.last_seen, helper_version: d.helper_version });

  // jobs past their time limit expire, and the ticket says so
  function expire(db) {
    for (const j of db.jobs) {
      const limit = j.status === 'queued' ? JOB_TTL_MS : j.status === 'sent' ? CONSENT_TTL_MS : 0;
      const since = Date.parse(j.status === 'sent' ? j.sent_at : j.created_at);
      if (limit && now() - since > limit) {
        j.status = 'expired'; j.finished_at = iso();
        log(j.ticket, `Device helper: "${j.fix_name}" on ${j.device_name} expired (${j.sent_at ? 'no answer to the pop-up' : 'the device did not check in'}). Nothing was run.`);
      }
    }
  }

  return {
    fixes() {
      return Object.entries(fixes()).map(([id, f]) => ({ id, name: f.name, what: f.what, platforms: f.platforms, enabled: !!f.enabled }));
    },

    setFixEnabled(id, enabled) {
      const x = JSON.parse(fs.readFileSync(fixesFile, 'utf8'));
      if (!x.fixes?.[id]) throw new Error(`No device fix called ${id}`);
      x.fixes[id].enabled = !!enabled;
      fs.writeFileSync(fixesFile, JSON.stringify(x, null, 2) + '\n');
      return x.fixes[id];
    },

    /** the helper's first call: the MDM enrolment token in, a device id and its own key out */
    enrol({ token, name, user, platform, version }) {
      const want = env.VIT_DEVICE_ENROL_TOKEN || '';
      if (!want || want.length < 16) throw Object.assign(new Error('Device enrolment is off: set VIT_DEVICE_ENROL_TOKEN (16+ characters)'), { code: 403 });
      if (!token || !same(hash(token), hash(want))) throw Object.assign(new Error('Wrong enrolment token'), { code: 401 });
      if (!PLATFORMS.includes(platform)) throw Object.assign(new Error('platform must be mac or windows'), { code: 400 });
      const db = load();
      const id = 'dev-' + crypto.randomBytes(6).toString('hex');
      const key = crypto.randomBytes(32).toString('base64url');
      db.devices[id] = { id, name: clean(name) || id, user: clean(user).toLowerCase(), platform, key_hash: hash(key), enrolled_at: iso(), last_seen: iso(), helper_version: clean(version, 20) };
      save(db);
      return { id, key };
    },

    /** the helper's own key; throws if it isn't right */
    device(id, key) {
      const d = load().devices[id];
      if (!d || !key || !same(d.key_hash, hash(key))) throw Object.assign(new Error('Unknown device'), { code: 401 });
      return d;
    },

    /** helper checks in: gets the next job for it (marked sent), or nothing */
    poll(id, key, { version, user } = {}) {
      this.device(id, key);
      const db = load();
      const d = db.devices[id];
      d.last_seen = iso(); if (version) d.helper_version = clean(version, 20);
      if (user && clean(user).includes('@')) d.user = clean(user).toLowerCase(); // keeps the email right if the person's sign-in changes
      expire(db);
      const j = db.jobs.find((x) => x.device === id && x.status === 'queued');
      if (j) { j.status = 'sent'; j.sent_at = iso(); }
      save(db);
      return j ? { job: { id: j.id, fix: j.fix, name: j.fix_name, what: j.fix_what, ticket: j.ticket, reason: j.reason } } : { job: null };
    },

    /** helper reports back: declined by the person, done or failed, with the script's output */
    result(id, key, { job, status, output }) {
      this.device(id, key);
      if (!['declined', 'done', 'failed'].includes(status)) throw Object.assign(new Error('status must be declined, done or failed'), { code: 400 });
      const db = load();
      const j = db.jobs.find((x) => x.id === job && x.device === id && x.status === 'sent');
      if (!j) throw Object.assign(new Error('No such job waiting on this device'), { code: 404 });
      j.status = status; j.finished_at = iso();
      j.output = String(output ?? '').slice(0, 4000);
      save(db);
      const head = { declined: 'the person said no, so nothing was run', done: 'done', failed: 'failed' }[status];
      log(j.ticket, `Device helper: "${j.fix_name}" on ${j.device_name}: ${head}.${j.output ? `\n\nOutput:\n${j.output}` : ''}`);
      return { ok: true };
    },

    list({ user } = {}) {
      const all = Object.values(load().devices).map(publicDevice);
      return user ? all.filter((d) => d.user === String(user).toLowerCase()) : all;
    },

    /** an agent asks for an approved fix on a device, for a ticket */
    runFix({ device, fix, ticket, reason = '', by = 'agent' }) {
      if (!ticket) throw new Error('A ticket is needed: every device fix is logged on its ticket');
      const db = load();
      expire(db); save(db);
      const d = db.devices[device];
      if (!d) throw new Error(`No enrolled device ${device}. Use devices_list to find it.`);
      const f = fixes()[fix];
      if (!f) throw new Error(`No approved fix called ${fix}. Use devices_fixes for the list.`);
      if (!f.enabled) throw new Error(`"${f.name}" is switched off in Settings > Tools > Device fixes`);
      if (!f.platforms.includes(d.platform)) throw new Error(`"${f.name}" isn't available on ${d.platform}`);
      if (db.jobs.some((x) => x.device === device && ['queued', 'sent'].includes(x.status))) throw new Error(`${d.name} already has a fix waiting. Check it with devices_job.`);
      const j = { id: 'job-' + crypto.randomBytes(5).toString('hex'), device, device_name: d.name, fix, fix_name: f.name, fix_what: f.what, ticket: String(ticket), reason: String(reason).slice(0, 300), by, status: 'queued', created_at: iso() };
      db.jobs.push(j);
      save(db);
      log(j.ticket, `Device helper: ${by} asked to run "${f.name}" on ${d.name}${j.reason ? ` (${j.reason})` : ''}. The person will be asked first. Job ${j.id}.`);
      return { job: j.id, status: j.status, note: `Queued. ${d.name} checks in about every minute, then ${d.user || 'the person'} sees a pop-up and must say yes. Check with devices_job.` };
    },

    job(id) {
      const db = load();
      expire(db); save(db);
      const j = db.jobs.find((x) => x.id === id);
      if (!j) throw new Error(`No job ${id}`);
      return j;
    },
  };
}
