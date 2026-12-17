// Remote support: enrolled computers and the remote sessions helpdesk agents run on them.
// The helper on each computer calls out to the office (no inbound ports). An agent requests a session
// for a ticket; the person sees "IT support wants to connect" and clicks Accept or Decline. While a session
// is open (up to 30 minutes, the person can end it at any time) the agent runs commands and takes
// screenshots as the signed-in person. Controlling the mouse and keyboard needs a second OK: the agent
// asks, the person clicks Allow, and from then on their own mouse or keyboard pauses the agent (Esc twice
// stops control); risky clicks get a countdown with Cancel first. Every step is written on the ticket.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const PLATFORMS = ['mac', 'windows'];
export const SESSION_MINUTES = 30;
export const CODE_MINUTES = 60; // a one-time install code works once, within the hour
const ASK_TTL_MS = 30 * 60e3; // a request not picked up in 30 minutes expires
const ANSWER_TTL_MS = 12 * 60e3; // the person has 10 minutes to answer the pop-up (+ slack)
const LOG_OUTPUT = 1500; // how much of a command's output goes on the ticket
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const clean = (s, n = 120) => String(s ?? '').replace(/[^\w .@:+()\-/]/g, '').slice(0, n);
const err = (msg, code) => Object.assign(new Error(msg), { code });
const OPEN = ['requested', 'asked', 'active'];
// remote control (the mouse and keyboard): off until the person allows it, inside an open session
export const CONTROL = ['off', 'asked', 'on', 'paused', 'declined', 'unavailable', 'stopped'];
const ACTIONS = ['click', 'double_click', 'right_click', 'middle_click', 'move', 'drag', 'scroll', 'type', 'key'];

/** width and height of a JPEG or PNG, read from its header */
export function imageSize(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1], len = b.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

/** one line for the ticket about what an action did */
function describe(a, r) {
  const where = r?.target?.name ? ` on ${r.target.role ? r.target.role + ' ' : ''}"${String(r.target.name).slice(0, 80)}"` : '';
  const pos = a.x !== undefined ? ` at (${Math.round(a.x)}, ${Math.round(a.y)})` : '';
  switch (a.action) {
    case 'type': return `typed ${JSON.stringify(String(a.text || '').slice(0, 200))}${where.replace(' on ', ' into ')}`;
    case 'key': return `pressed ${[].concat(a.keys).join('+')}${where}`;
    case 'scroll': return `scrolled ${a.dy || 0} lines${pos}`;
    case 'drag': return `dragged from (${a.x}, ${a.y}) to (${a.to_x}, ${a.to_y})${where}`;
    case 'move': return `moved the pointer${pos}`;
    default: return `${{ click: 'clicked', double_click: 'double-clicked', right_click: 'right-clicked', middle_click: 'middle-clicked' }[a.action] || a.action}${pos}${where}`;
  }
}

const CONTROL_ASK_TTL_MS = 3 * 60e3; // the helper's question times out after 110 seconds
export function createDeviceStore({ dataDir, env = process.env, log = () => {}, now = () => Date.now() }) {
  const file = path.join(dataDir, 'devices.json');
  const shots = path.join(dataDir, 'remote-screens');
  const load = () => {
    const db = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    return { devices: db.devices || {}, sessions: db.sessions || [], codes: db.codes || {} };
  };
  const save = (db) => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(db, null, 2)); fs.renameSync(file + '.tmp', file); };
  const iso = (t = now()) => new Date(t).toISOString();
  const publicDevice = (d) => ({ id: d.id, name: d.name, user: d.user, platform: d.platform, enrolled_at: d.enrolled_at, last_seen: d.last_seen, helper_version: d.helper_version });
  const close = (s, status, by, note) => {
    s.status = status; s.ended_at = iso(); s.ended_by = by;
    for (const c of s.commands) if (c.status !== 'done') c.status = 'cancelled';
    log(s.ticket, `Remote session on ${s.device_name}: ${note}`);
  };

  // requests nobody answered and sessions past their time end, and the ticket says so
  function tidy(db) {
    for (const s of db.sessions) {
      if (s.status === 'requested' && now() - Date.parse(s.created_at) > ASK_TTL_MS) close(s, 'expired', 'system', 'the computer did not check in, so the request expired. Nothing was done.');
      else if (s.status === 'asked' && now() - Date.parse(s.asked_at) > ANSWER_TTL_MS) close(s, 'expired', 'system', 'no answer to the request, so nothing was done.');
      else if (s.status === 'active' && now() > Date.parse(s.ends_at)) close(s, 'ended', 'system', `ended after ${SESSION_MINUTES} minutes.`);
      // the Allow question closes itself after 110 seconds; an ask still open well after that never reached the person, or the
      // helper stopped before it answered. Without this the session would wait for an answer forever and refuse to ask again.
      if (s.status === 'active' && s.control === 'asked' && now() - Date.parse(s.control_at) > CONTROL_ASK_TTL_MS) {
        s.control = 'unavailable'; s.control_at = iso(); s.control_error = 'the computer never answered the question about control (the helper may have stopped)';
        log(s.ticket, `Remote session on ${s.device_name}: remote control couldn't start, so nothing was done: ${s.control_error}. You can ask again.`);
      }
    }
  }
  function mine(db, id, key) {
    const d = db.devices[id];
    if (!d || !key || !same(d.key_hash, hash(key))) throw err('Unknown device', 401);
    return d;
  }

  return {
    /** for one computer, installed by hand: a code that works once, and whose computer it is */
    installCode({ user }) {
      const email = String(user || '').trim().toLowerCase();
      if (!/^[\w.+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email) || email.length > 120) throw err('Give the email address of the person whose computer it is', 400);
      const db = load(), code = 'once-' + crypto.randomBytes(18).toString('hex');
      for (const [h, c] of Object.entries(db.codes)) if (now() > Date.parse(c.expires)) delete db.codes[h];
      db.codes[hash(code)] = { user: email, expires: iso(now() + CODE_MINUTES * 60e3) };
      save(db);
      return { code, user: email, minutes: CODE_MINUTES };
    },

    /** the helper's first call: the MDM enrolment token (or a one-time code) in, a device id and its own key out */
    enrol({ token, name, user, platform, version }) {
      if (!PLATFORMS.includes(platform)) throw err('platform must be mac or windows', 400);
      const db = load(), h = hash(token || ''), once = Object.hasOwn(db.codes, h) ? db.codes[h] : null;
      const want = env.VIT_DEVICE_ENROL_TOKEN || '';
      if (once) {
        delete db.codes[h]; // used or too late: it's gone either way
        if (now() > Date.parse(once.expires)) { save(db); throw err('This install command has expired: make a new one in Settings', 401); }
      } else if (!want || want.length < 16) throw err('Enrolment is off: set VIT_DEVICE_ENROL_TOKEN (16+ characters)', 403);
      else if (!token || !same(hash(token), hash(want))) throw err('Wrong enrolment token', 401);
      const id = 'dev-' + crypto.randomBytes(6).toString('hex');
      const key = crypto.randomBytes(32).toString('base64url');
      db.devices[id] = { id, name: clean(name) || id, user: once ? once.user : clean(user).toLowerCase(), ...(once ? { user_set: true } : {}), platform, key_hash: hash(key), enrolled_at: iso(), last_seen: iso(), helper_version: clean(version, 20) };
      save(db);
      return { id, key };
    },

    /** helper checks in: a request to ask the person about, or the open session and its waiting commands */
    poll(id, key, { version, user, in_session } = {}) {
      const db = load();
      const d = mine(db, id, key);
      d.last_seen = iso(); if (version) d.helper_version = clean(version, 20);
      if (!d.user_set && user && clean(user).includes('@')) d.user = clean(user).toLowerCase(); // follows the person's sign-in
      tidy(db);
      const s = db.sessions.find((x) => x.device === id && OPEN.includes(x.status));
      let out = { session: null };
      // a check-in from inside a running session (in_session) never takes a new request: that loop is about to
      // stop, so the person would never see it. The helper's next ordinary check-in asks them.
      if (s?.status === 'requested' && in_session && in_session !== s.id) out = { session: null };
      else if (s?.status === 'requested') { s.status = 'asked'; s.asked_at = iso(); out = { ask: { id: s.id, ticket: s.ticket, reason: s.reason, by: s.by, minutes: SESSION_MINUTES } }; }
      else if (s?.status === 'active') {
        const cmds = s.commands.filter((c) => c.status === 'queued');
        for (const c of cmds) { c.status = 'sent'; c.sent_at = iso(); }
        out = { session: { id: s.id, ends_at: s.ends_at, control: s.control || 'off' }, commands: cmds.map((c) => ({ id: c.id, type: c.type, command: c.command, ...(c.payload ? { payload: c.payload } : {}) })) };
      }
      save(db);
      return out;
    },

    /** the person's answer, or the end of the session from the computer (End session clicked, or a problem) */
    answer(id, key, { session, action, error }) {
      const db = load();
      mine(db, id, key);
      const s = db.sessions.find((x) => x.id === session && x.device === id);
      if (!s) throw err('No such session on this device', 404);
      if (action === 'accept' && s.status === 'asked') {
        s.status = 'active'; s.accepted_at = iso(); s.ends_at = iso(now() + SESSION_MINUTES * 60e3);
        log(s.ticket, `Remote session on ${s.device_name}: the person accepted. ${s.by} is connected for up to ${SESSION_MINUTES} minutes; the person can end it at any time.`);
      } else if (action === 'decline' && s.status === 'asked') close(s, 'declined', 'person', 'the person declined, so nothing was done.');
      else if (action === 'end' && OPEN.includes(s.status)) close(s, 'ended', 'person', 'the person ended the session.');
      else if (action === 'failed' && OPEN.includes(s.status)) close(s, 'failed', 'system', `the request couldn't be shown on the computer, so nothing was done: ${String(error || '').slice(0, 300)}`);
      else if (action.startsWith('control_') && s.status === 'active') {
        const was = s.control || 'off';
        const to = { control_allow: was === 'asked' && 'on', control_decline: was === 'asked' && 'declined', control_failed: was === 'asked' && 'unavailable',
          control_pause: was === 'on' && 'paused', control_resume: was === 'paused' && 'on', control_stop: ['on', 'paused', 'asked'].includes(was) && 'stopped' }[action];
        if (!to) throw err(`Remote control is ${was}`, 409);
        s.control = to; s.control_at = iso();
        if (to === 'declined') s.control_declines = (s.control_declines || 0) + 1;
        if (to === 'unavailable') s.control_error = String(error || '').slice(0, 400);
        if (to === 'on') delete s.control_error;
        const note = {
          on: was === 'paused' ? 'the person let IT support carry on controlling the mouse and keyboard.' : `the person allowed ${s.by} to control the mouse and keyboard. Moving their own mouse or typing pauses it; Esc twice stops it.`,
          declined: 'the person declined remote control, so the agent can\'t use the mouse or keyboard. Commands and screenshots still work.',
          unavailable: `remote control couldn't start, so nothing was done: ${String(error || 'the computer gave no reason').slice(0, 400)}`,
          paused: 'the person used their own mouse or keyboard, so remote control is paused until they let IT support carry on.',
          stopped: 'the person stopped remote control (Esc twice or Stop control). Commands and screenshots still work; ask again if control is still needed.',
        }[to];
        log(s.ticket, `Remote session on ${s.device_name}: ${note}`);
      } else throw err(`The session is ${s.status}`, 409);
      save(db);
      return { ok: true, status: s.status };
    },

    /** a command's output (or a screenshot) from the computer */
    result(id, key, { session, command, output, exit, image }) {
      const db = load();
      mine(db, id, key);
      const s = db.sessions.find((x) => x.id === session && x.device === id);
      const c = s?.commands.find((x) => x.id === command && x.status === 'sent');
      if (!c) throw err('No such command waiting on this device', 404);
      c.status = 'done'; c.done_at = iso(); c.exit = exit === undefined || exit === '' ? null : Number(exit);
      c.output = String(output ?? '').slice(0, 20000);
      const keep = () => {
        fs.mkdirSync(shots, { recursive: true });
        const bytes = Buffer.from(String(image), 'base64');
        c.image = path.join(shots, `${s.id}-${c.id}.${bytes[0] === 0xff && bytes[1] === 0xd8 ? 'jpg' : 'png'}`);
        fs.writeFileSync(c.image, bytes);
        const size = imageSize(bytes);
        if (size) s.screen = size; // the agent's clicks are in this picture's pixels
      };
      if (c.type === 'screenshot' && image) {
        keep();
        log(s.ticket, `Remote session on ${s.device_name}: took a screenshot.`);
      } else if (c.type === 'control') {
        // the helper answers the "control your mouse and keyboard?" question with /device/answer; this only closes the command
      } else if (c.type === 'action') {
        let r = {};
        try { r = JSON.parse(c.output || '{}'); } catch { r = { error: c.output }; }
        c.result = r;
        if (image) keep();
        const a = c.payload || {};
        if (r.ok) log(s.ticket, `Remote session on ${s.device_name}: ${describe(a, r)}.${r.confirmed_by_person ? ' (The person was shown a countdown first and let it go ahead.)' : ''}`);
        else if (r.cancelled) log(s.ticket, `Remote session on ${s.device_name}: the person cancelled: ${r.why || describe(a, r)}. Nothing was done.`);
        else if (r.refused) log(s.ticket, `Remote session on ${s.device_name}: refused to type into a password field. Only the person types passwords.`);
        else if (r.paused && (s.control || 'off') === 'on') { s.control = 'paused'; s.control_at = iso(); log(s.ticket, `Remote session on ${s.device_name}: paused, the person used their own mouse or keyboard. Nothing was done.`); }
        else if (r.stopped && ['on', 'paused'].includes(s.control)) { s.control = 'stopped'; s.control_at = iso(); log(s.ticket, `Remote session on ${s.device_name}: the person pressed Esc twice and took back control. Nothing was done.`); }
        else if (r.error) log(s.ticket, `Remote session on ${s.device_name}: couldn't ${describe(a, {}).replace(/ed\b/, '')}: ${String(r.error).slice(0, 300)}`);
      } else {
        const out = c.output.length > LOG_OUTPUT ? c.output.slice(0, LOG_OUTPUT) + '\n…(cut)' : c.output;
        log(s.ticket, `Remote session on ${s.device_name}: ran \`${c.command || c.type}\` (exit ${c.exit ?? '?'})${out ? `\n\n${out}` : ''}`);
      }
      save(db);
      return { ok: true };
    },

    list({ user } = {}) {
      const all = Object.values(load().devices).map(publicDevice);
      return user ? all.filter((d) => d.user === String(user).toLowerCase()) : all;
    },

    sessions({ open = false } = {}) {
      const db = load();
      return db.sessions.filter((s) => !open || OPEN.includes(s.status)).map(({ commands, ...s }) => ({ ...s, commands: commands.length }));
    },

    /** an agent asks to connect to a person's computer for a ticket */
    requestSession({ device, ticket, reason = '', by = 'agent' }) {
      if (!ticket) throw new Error('A ticket is needed: every remote session is logged on its ticket');
      const db = load();
      tidy(db); save(db);
      const d = db.devices[device];
      if (!d) throw new Error(`No enrolled computer ${device}. Use remote_devices to find it.`);
      if (db.sessions.some((x) => x.device === device && OPEN.includes(x.status))) throw new Error(`${d.name} already has a remote session requested or open. Check it with remote_session_status.`);
      const s = { id: 'rs-' + crypto.randomBytes(5).toString('hex'), device, device_name: d.name, user: d.user, ticket: String(ticket), reason: String(reason).slice(0, 300), by, status: 'requested', created_at: iso(), commands: [] };
      db.sessions.push(s);
      save(db);
      log(s.ticket, `Remote session on ${d.name}: ${by} asked to connect${s.reason ? ` (${s.reason})` : ''}. Waiting for the person to accept. Session ${s.id}.`);
      return { session: s.id, status: s.status, note: `Requested. ${d.name} checks in about every minute, then ${d.user || 'the person'} sees the request and has 10 minutes to accept. Check with remote_session_status.` };
    },

    /** an agent runs something in an open session: a command (zsh/bash on Mac, PowerShell on Windows) or a screenshot */
    queue({ session, type = 'command', command = '', payload = null }) {
      const db = load();
      tidy(db);
      const s = db.sessions.find((x) => x.id === session);
      const fail = (m) => { save(db); throw new Error(m); };
      if (!s) fail(`No session ${session}`);
      if (s.status !== 'active') fail(`The session is ${s.status}, not open. ${['asked', 'requested'].includes(s.status) ? 'Wait for the person to accept.' : 'Request a new one if the person still needs help.'}`);
      if (type === 'command' && !String(command).trim()) fail('Give a command');
      const control = s.control || 'off';
      if (type === 'control') {
        if (control === 'on') fail('You already have control of the mouse and keyboard.');
        if (control === 'paused') fail('Control is paused: the person used their own mouse or keyboard. They choose when you carry on (a window on their screen asks them). Ask in a public comment if you need them to.');
        if (control === 'asked') fail('Already waiting for the person to allow control. Check with remote_session_status.');
        if (control === 'declined' && s.control_declines >= 2) fail('The person declined remote control twice. Don\'t ask again in this session: work with commands, or ask the person to do the steps.');
        s.control = 'asked'; s.control_at = iso(); s.control_asks = (s.control_asks || 0) + 1;
        log(s.ticket, `Remote session on ${s.device_name}: ${s.by} asked to control the mouse and keyboard${payload?.reason ? ` (${String(payload.reason).slice(0, 300)})` : ''}. Waiting for the person to allow it.`);
      }
      if (type === 'action') {
        if (control !== 'on') fail({
          off: 'You don\'t have control of the mouse and keyboard yet: ask with remote_request_control, and the person has to allow it.',
          asked: 'Waiting for the person to allow control. Check with remote_session_status.',
          paused: 'Control is paused: the person used their own mouse or keyboard. Nothing was done. They choose when you carry on; ask in a public comment if you need to.',
          declined: 'The person declined remote control. Use commands, or ask them to do the step.',
          unavailable: `Remote control couldn't start on the computer: ${s.control_error || 'no reason given'}. Ask again with remote_request_control once that's sorted.`,
          stopped: 'The person took back control (Esc twice or Stop control). Nothing was done. Ask with remote_request_control if you still need it.',
        }[control]);
        if (!ACTIONS.includes(payload?.action)) fail(`Unknown action: use one of ${ACTIONS.join(', ')}`);
        if (payload.x !== undefined && !s.screen) fail('Take a screenshot first (remote_screenshot): positions are pixels in your latest screenshot.');
        if (s.screen) payload = { ...payload, img_w: s.screen.w, img_h: s.screen.h };
      }
      const c = { id: 'c' + (s.commands.length + 1), type, command: type === 'command' ? String(command).slice(0, 4000) : '', ...(payload ? { payload } : {}), status: 'queued', at: iso() };
      s.commands.push(c);
      save(db);
      return c.id;
    },

    command(session, id) {
      const s = load().sessions.find((x) => x.id === session);
      return s?.commands.find((c) => c.id === id) || null; // .image is the screenshot file, if any
    },

    session(id) {
      const db = load();
      tidy(db); save(db);
      const s = db.sessions.find((x) => x.id === id);
      if (!s) throw new Error(`No session ${id}`);
      return { ...s, control: s.control || 'off', commands: s.commands.map(({ image, ...c }) => ({ ...c, screenshot: !!image })) };
    },

    /** the agent disconnects, with a one-line summary of what it did for the ticket */
    endSession(id, { summary = '', by = 'agent' } = {}) {
      const db = load();
      const s = db.sessions.find((x) => x.id === id);
      if (!s) throw new Error(`No session ${id}`);
      if (!OPEN.includes(s.status)) return { status: s.status };
      close(s, 'ended', by, `${by} disconnected.${summary ? ` ${String(summary).slice(0, 500)}` : ''}`);
      save(db);
      return { status: s.status };
    },
  };
}
