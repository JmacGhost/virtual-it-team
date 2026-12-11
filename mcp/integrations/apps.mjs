// The app register: which apps the team set up, who owns each one, and who approved what.
//   propose -> senior IT approves the app AND its owner -> stage (hidden test copy) -> the owner tests it
//   -> senior IT approves the release -> live, with the owner approving access from then on.
// An app the company already uses only needs its access group: propose (setup 'group') -> senior IT approves -> group, owner, live.
// Guardrails live here, not in the agent's prompt:
//  - the owner is someone active in HR, and not the person who asked for the app
//  - an approval only counts for the exact app, owner and groups written on that change request
//  - every step is added to the app's history; nothing is ever removed from it
// Kept in data/app-register.json (released apps become requestable from here) and data/access-log.json (who was given what).
import fs from 'node:fs';
import path from 'node:path';
import { readJson, now } from './lib.mjs';
import { createNaming } from './naming.mjs';

export const appKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const ME = 'help-desk-access-manager';
const DONE = ['resolved', 'closed'];
const mail = (s) => String(s || '').replace(/^user:/, '').trim().toLowerCase();
const writeAtomic = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(`${f}.tmp`, JSON.stringify(v, null, 2)); fs.renameSync(`${f}.tmp`, f); };

export const registerFile = (dataDir) => path.join(dataDir, 'app-register.json');
export const accessLogFile = (dataDir) => path.join(dataDir, 'access-log.json');
export const readRegister = (dataDir) => readJson(registerFile(dataDir), { apps: {} });
// What people can ask for: the list a person keeps in config, plus every app the team has released.
export function requestableItems({ configDir, dataDir }) {
  const listed = readJson(path.join(configDir, 'requestable-access.json'), { items: [] }).items || [];
  const released = dataDir ? Object.values(readRegister(dataDir).apps).filter((a) => a.status === 'released') : [];
  return [...listed, ...released.filter((a) => !listed.some((x) => appKey(x.name) === a.key)).map((a) => ({
    name: a.name, type: 'app', description: a.description, approver: a.owner, governed: true, group_name: a.group.name, m365_group_id: a.group.id, okta_group_id: a.group.id,
  }))];
}
export function logAccess(dataDir, entry) {
  const f = accessLogFile(dataDir), log = readJson(f, { granted: [] });
  log.granted.push({ at: now(), ...entry });
  writeAtomic(f, log);
}

export function createApps({ env = {}, dataDir, configDir, sd, hr }) {
  const naming = createNaming(env, configDir);
  const load = () => readRegister(dataDir);
  const save = (r) => writeAtomic(registerFile(dataDir), r);
  const get = (r, name) => r.apps[appKey(name)];
  const must = (r, name) => { const a = get(r, name); if (!a) throw new Error(`"${name}" isn't in the app register. Propose it first with app_propose.`); return a; };
  const note = (a, by, what, ref) => a.history.push({ at: now(), by, what, ...(ref ? { ref } : {}) });

  function ownerFromHr(who, requester) {
    const p = hr.getPerson(who);
    if (p.status !== 'active') throw new Error(`${p.name} can't own an app: their HR status is "${p.status}". Pick someone who works here now.`);
    if (mail(p.work_email) === mail(requester)) throw new Error(`${p.name} asked for this, so they can't also own it and approve themselves. Name their manager or the head of the team that will use it.`);
    return p;
  }
  // One change request for senior IT. `bind` is what the approval is for; it's checked again before anything is done.
  async function raiseChange({ summary, lines, risk, ticket, bind, by = ME }) {
    const from = await sd.getTicket(ticket);
    let c = await sd.createTicket({
      summary: `Change request: ${summary}`, description: ['CHANGE REQUEST (needs senior IT approval before anything changes)', ...lines, `Risk: ${risk}`, `From: ${ticket}  Raised by: ${by}`].join('\n'),
      requester: from.requester, priority: risk === 'high' ? 'P2' : 'P3', category: 'change-request', assignee: env.CHANGE_APPROVER || 'senior-it', type: 'change', channel: 'claude',
    });
    c = await sd.updateTicket(c.id, { approval_needed: true, meta: { itil: 'change', change: { risk, related_ticket: ticket, requested_by: by, ...bind } } });
    await sd.addComment(ticket, { body: `Change request ${c.id} raised for senior IT: ${summary}. Nothing changes until they decide.`, visibility: 'internal', author: by });
    return c;
  }
  // Senior IT's answer on one change request, if it really is for this.
  async function decision(id, bind) {
    if (!id) return { status: 'not_raised' };
    const c = (await sd.getTicket(id)).meta?.change || {};
    for (const [k, v] of Object.entries(bind)) if (JSON.stringify(c[k]) !== JSON.stringify(v)) throw new Error(`Change request ${id} isn't for this (${k} is different). Raise a new one.`);
    if (!c.decision) return { status: 'waiting', change: id };
    return { status: c.decision, change: id, by: c.decided_by, at: c.decided_at, reason: c.reason };
  }
  // The work a change described is finished, so its ticket closes.
  async function finish(id, body) {
    if (!id) return;
    const c = await sd.getTicket(id);
    if (DONE.includes(c.status)) return;
    await sd.addComment(id, { body, visibility: 'internal', author: ME });
    await sd.updateTicket(id, { status: 'resolved' });
  }
  const newAppBind = (a) => ({ kind: 'new_app', app: a.key, owner: a.owner, setup: a.setup });
  const approvalOf = (a) => decision(a.change, newAppBind(a));

  return {
    get: (name) => get(load(), name) || null,
    finish, decision, raiseChange,

    async propose({ ticket_id, app_name, owner, setup = 'sso', for_requester = true, description, reason, risk = 'medium', cost, data }) {
      const t = await sd.getTicket(ticket_id), key = appKey(app_name);
      if (!key) throw new Error('App name is empty.');
      if (requestableItems({ configDir, dataDir }).some((x) => appKey(x.name) === key)) throw new Error(`${app_name} is already on the list. Use access_request_approval.`);
      const r = load(), cur = r.apps[key];
      if (cur) {
        const verdict = cur.status === 'proposed' ? await approvalOf(cur) : null;
        if (verdict?.status !== 'rejected') {
          if (for_requester && !cur.waiting.includes(ticket_id)) { cur.waiting.push(ticket_id); note(cur, ME, `${mail(t.requester)} asked for it too`, ticket_id); save(r); }
          return { already_in_progress: true, app: cur.name, status: cur.status, owner: cur.owner, change: cur.change, next: 'This ticket is on the waiting list. Tell the requester the app is being set up; their request carries on by itself when it goes live.' };
        }
      }
      const o = ownerFromHr(owner, t.requester);
      const group = naming.appGroup(app_name, 'users');
      const a = { key, setup, name: app_name.trim(), description: description.trim(), owner: mail(o.work_email), owner_name: o.name, status: 'proposed', proposed_at: now(), ticket: ticket_id, waiting: [...new Set([...(cur?.waiting || []), ...(for_requester ? [ticket_id] : [])])], history: cur?.history || [] };
      const c = await raiseChange({
        ticket: ticket_id, risk, bind: newAppBind(a), summary: setup === 'group' ? `Access group for ${a.name}, owned by ${o.name}` : `New app ${a.name}, owned by ${o.name}`,
        lines: [`App: ${a.name}. ${a.description}`, `Owner: ${o.name} (${o.job_title || 'no job title'}, ${a.owner})`, `Reason: ${reason}`, `Cost: ${cost || 'not known'}`, `Company data in it: ${data || 'not known'}`,
          ...(setup === 'group'
            ? [`If you approve: the Access Manager creates the group ${group} and puts ${a.name} on the request list. The owner approves who gets access. Nobody is added by this change. You are not asked again.`, 'Rollback: take it off the request list; the group is empty.']
            : ['If you approve: the Access Manager sets up a hidden test copy and the owner tests it. You are asked again before it goes live. After that the owner approves who gets access.', 'Rollback: nothing is live yet; the test copy is switched off.'])],
      });
      a.change = c.id;
      note(a, ME, `Proposed to senior IT with ${o.name} as owner`, c.id);
      r.apps[key] = a; save(r);
      return { app: a.name, owner: a.owner, change: c.id, status: 'waiting for senior IT', next: `Tell the requester it is with senior IT. You are woken when they decide; then run ${setup === 'group' ? 'app_create_group' : 'sso_stage_app'}.` };
    },

    // Called by sso_stage_app before anything is created. Throws unless senior IT approved this app with this owner.
    async assertApproved(name, setup = 'sso') {
      const r = load(), a = must(r, name);
      if (a.setup !== setup) throw new Error(`Senior IT was asked for ${a.setup === 'group' ? 'an access group only: use app_create_group' : 'a full app setup with a test: use sso_stage_app'}.`);
      if (a.status === 'released') throw new Error(`${a.name} is already live. Use access_request_approval.`);
      const v = await approvalOf(a);
      if (v.status !== 'approved') throw new Error(`${a.name} can't be set up yet: ${v.status === 'waiting' ? `senior IT hasn't decided ${a.change}` : `senior IT ${v.status} ${a.change}${v.reason ? `: ${v.reason}` : ''}`}.`);
      const p = hr.getPerson(a.owner);
      if (p.status !== 'active') throw new Error(`${p.name} is no longer active in HR. Name a new owner with app_request_owner_change first.`);
      if (a.status === 'proposed') { Object.assign(a, { status: 'approved', approved_by: v.by, approved_at: v.at }); note(a, v.by, `Approved the app and ${a.owner_name} as owner`, a.change); save(r); }
      return a;
    },
    // An app already in use: create its access group and hand it to the owner. `makeGroup(name)` returns the group's id.
    async createGroup({ app_name }, makeGroup) {
      if (get(load(), app_name)?.status === 'released') return { already_live: true };
      const ok = await this.assertApproved(app_name, 'group'), group = naming.appGroup(app_name, 'users');
      const id = await makeGroup(group, `People who can use ${ok.name}. Created by the Virtual IT Team, change ${ok.change}.`);
      const r = load(), a = must(r, app_name);
      const ot = await sd.createTicket({ summary: `You now own access to ${a.name}`, description: `Senior IT approved ${a.owner_name} as the owner of ${a.name} on ${a.change}.`, requester: a.owner, priority: 'P3', category: 'access', assignee: ME, channel: 'portal' });
      await sd.updateTicket(ot.id, { status: 'in_progress', meta: { itil: 'service_request', doc: { none: 'App handover: see the app register' }, chat: { provider: 'direct', channel: null, thread: null, delivered_at: now() } } });
      await new Promise((f) => setTimeout(f, 5)); // the message must be later than delivered_at to be sent
      await sd.addComment(ot.id, { author: ME, visibility: 'public', body: `Hi ${a.owner_name.split(' ')[0]}, you now own access to ${a.name}. When someone asks for it, I'll message you and you reply "approve" or "reject". If you want someone else to own it, just tell me.` });
      await sd.updateTicket(ot.id, { status: 'resolved' });
      Object.assign(a, { status: 'released', released_at: now(), owner_ticket: ot.id, group: { name: group, id } });
      note(a, ME, `Created ${group} and handed ${a.name} to ${a.owner_name}, who now approves access`, ot.id); save(r);
      await finish(a.change, `${group} is created and ${a.name} is on the request list. ${a.owner_name} approves who gets access. Nobody was added.`);
      return { app: a.name, group, owner: a.owner, owner_told: `The handover message is on ${ot.id}. Don't send another.` };
    },
    async staged(name, { project, owner_ticket }) {
      const r = load(), a = must(r, name);
      Object.assign(a, { status: 'testing', project, owner_ticket });
      note(a, ME, `Created the hidden test copy and asked ${a.owner_name} to test it`, owner_ticket); save(r);
      await finish(a.change, `${a.name} is set up as a hidden test copy. ${a.owner_name} is testing it on ${owner_ticket}. The release comes to you as its own change request.`);
    },
    async releaseRaised(name, change, by) {
      const r = load(), a = must(r, name);
      a.release_change = change; note(a, by, 'Said the test passed'); note(a, ME, 'Asked senior IT to approve the release', change); save(r);
    },
    async released(name, { group, approved_by, owner_in_idp }) {
      const r = load(), a = must(r, name);
      Object.assign(a, { status: 'released', released_at: now(), group, release_approved_by: approved_by, owner_in_idp });
      note(a, approved_by, 'Approved the release', a.release_change);
      note(a, ME, `Made it live and handed it to ${a.owner_name}, who now approves access`, a.owner_ticket); save(r);
      await finish(a.release_change, `${a.name} is live. ${a.owner_name} owns it and approves who gets access.`);
      return a;
    },
    // Requests that were waiting for the app. `resume` asks the owner for each one.
    async resumeWaiting(name, resume) {
      const r = load(), a = must(r, name), out = [], left = [];
      for (const id of a.waiting) {
        try {
          const t = await sd.getTicket(id);
          if (DONE.includes(t.status)) { out.push({ ticket: id, skipped: 'already closed' }); continue; }
          out.push({ ticket: id, ...(await resume(t, a)) });
        } catch (e) { left.push(id); out.push({ ticket: id, problem: e.message }); }
      }
      a.waiting = left; save(r);
      return out;
    },

    // A new owner (the old one is leaving, or moved team) also goes to senior IT.
    async requestOwnerChange({ ticket_id, app_name, new_owner, reason }) {
      const r = load(), a = must(r, app_name), o = ownerFromHr(new_owner), to = mail(o.work_email);
      if (to === a.owner) throw new Error(`${o.name} already owns ${a.name}.`);
      if (a.status === 'proposed') throw new Error(`${a.name} is still waiting for senior IT on ${a.change}. They can reject it, and you propose it again with the right owner.`);
      if (a.status === 'testing') throw new Error(`${a.owner_name} is testing ${a.name}. Change the owner once it's live, or ask a person in senior IT to step in.`);
      const c = await raiseChange({ ticket: ticket_id, risk: 'medium', bind: { kind: 'app_owner', app: a.key, owner: to }, summary: `${o.name} takes over ${a.name} from ${a.owner_name}`, lines: [`App: ${a.name}`, `Owner now: ${a.owner_name} (${a.owner})`, `New owner: ${o.name} (${o.job_title || 'no job title'}, ${to})`, `Reason: ${reason}`, 'If you approve: the new owner approves who gets access from then on.', 'Rollback: change the owner back.'] });
      a.owner_change = { change: c.id, to }; note(a, ME, `Asked senior IT to make ${o.name} the owner`, c.id); save(r);
      return { app: a.name, change: c.id, next: 'You are woken when senior IT decides; then run app_apply_owner_change.' };
    },
    async applyOwnerChange({ app_name }, setOwner) {
      const r = load(), a = must(r, app_name), w = a.owner_change;
      if (!w) throw new Error(`No owner change is waiting for ${a.name}.`);
      const v = await decision(w.change, { kind: 'app_owner', app: a.key, owner: w.to });
      if (v.status !== 'approved') throw new Error(`Senior IT hasn't approved ${w.change} (${v.status}).`);
      const o = ownerFromHr(w.to), old = a.owner_name;
      // in the identity provider the new owner is added; nothing is removed by an agent
      if (a.status === 'released') a.owner_in_idp = await setOwner(a, w.to);
      Object.assign(a, { owner: w.to, owner_name: o.name }); delete a.owner_change;
      note(a, v.by, `Approved ${o.name} as the new owner`, w.change); note(a, ME, `Moved ownership from ${old} to ${o.name}`); save(r);
      await finish(w.change, `${o.name} now owns ${a.name}.`);
      return { app: a.name, owner: a.owner, previous_owner: old, in_identity_provider: a.owner_in_idp };
    },
    view: () => appsView({ dataDir, configDir, sd, hr }),
  };
}

// Everything in one place for senior IT: each app, its owner, every approval, who has access, and what needs attention.
export async function appsView({ dataDir, configDir, sd, hr }) {
  const granted = readJson(accessLogFile(dataDir), { granted: [] }).granted;
  const who = (name) => granted.filter((g) => appKey(g.access) === appKey(name)).map(({ at, person, approved_by, ticket }) => ({ at, person, approved_by, ticket }));
  const tickets = sd ? await sd.search({ limit: 1000 }) : [];
  const apps = Object.values(readRegister(dataDir).apps).map((a) => {
    let owner_status = 'not in HR'; try { owner_status = hr.getPerson(a.owner).status; } catch {}
    const open = [a.change, a.release_change, a.owner_change?.change].filter(Boolean).map((id) => tickets.find((t) => t.id === id)).filter((t) => t?.approval_needed && !t.meta?.change?.decision);
    const rejected = [a.status === 'proposed' && a.change, a.status === 'testing' && a.release_change].filter(Boolean).some((id) => tickets.find((t) => t.id === id)?.meta?.change?.decision === 'rejected');
    return { name: a.name, description: a.description, status: rejected ? 'rejected' : a.status, owner: a.owner, owner_name: a.owner_name, owner_status, owner_in_idp: a.owner_in_idp || null, group: a.group?.name || null, waiting: a.waiting, needs_you: open.map((t) => ({ id: t.id, summary: t.summary.replace(/^Change request:\s*/i, '') })), access: who(a.name), history: a.history };
  });
  const listed = requestableItems({ configDir, dataDir }).filter((x) => !x.governed).map((x) => ({ name: x.name, description: x.description, approver: x.approver, access: who(x.name) }));
  return { apps, listed };
}
