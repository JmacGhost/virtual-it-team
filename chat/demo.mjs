// The example buttons in the IT Help chat: one ticket, played from start to finish by a script.
// It shows how the team works a ticket without starting an agent. The ticket has the type "demo" and "[Demo]" in its name,
// so the listener, the desk review and the agents' ticket search all leave it alone. Jira only gets a copy with VIT_JIRA_DEMO=true. It has no chat
// address, so nothing is sent to Slack, Teams or webhooks. Steps are kept on the ticket itself: no extra tickets.
import fs from 'node:fs';
import path from 'node:path';

const T = 'help-desk-triage', TECH = 'help-desk-tech', LEAD = 'help-desk-lead', ACCESS = 'help-desk-access-manager';
const NET = 'infrastructure-engineer', EP = 'infrastructure-engineer', ASSET = 'it-asset-manager';
const step = (summary, assignee, kind = 'handoff') => ({ summary, assignee, kind });

// Each beat: by (who does it), status / assignee (the ticket moves), say (to the person), note (internal),
// user (the person answers), add / done (steps by number), approval (who was asked, then "approved").
export const DEMOS = {
  request: {
    summary: 'Access to Figma', category: 'access', priority: 'P4', itil: 'service_request',
    text: 'Could I get access to Figma please? I need it for the website redesign with the design team.',
    beats: [
      { by: T, status: 'triaged', assignee: ACCESS, note: 'Triage: app access, P4, service request. Goes to the Access Manager.' },
      { by: ACCESS, status: 'in_progress', approval: 'asked', say: 'Thanks, I can help with that. I\'ve asked the owner of Figma to approve it.' },
      { by: ACCESS, approval: 'approved', note: 'The owner of Figma approved the access.' },
      { by: ACCESS, add: [step('Add the person to the Figma group', ACCESS, 'subtask')], note: 'Adding them to the Figma group.' },
      { by: ACCESS, done: [0], status: 'waiting_on_user', say: 'You now have access to Figma. Please sign in with your work account and tell me if it works.' },
      { user: 'It works, thank you!' },
      { by: ACCESS, status: 'resolved', note: 'Confirmed by the person. The fix is linked to its help article.' },
      { by: ACCESS, status: 'closed', say: 'Great, I\'ll close this now. Have fun with the redesign.' },
    ],
  },
  project: {
    summary: 'New office in Manchester for 12 people', category: 'project', priority: 'P3', itil: 'service_request',
    text: 'We are opening a new office in Manchester on 2 February for 12 people. Can IT set up the network, Wi-Fi, desks and laptops so it is ready on day one?',
    beats: [
      { by: T, status: 'triaged', assignee: LEAD, note: 'Triage: a project with several teams. Goes to the Help Desk Lead.' },
      { by: LEAD, status: 'in_progress', add: [step('Plan the network and Wi-Fi', NET), step('Prepare 12 laptops', EP), step('Order desks equipment and register it', ASSET)], say: 'We\'re on it. The network, laptops and equipment are each with a specialist.' },
      { by: NET, done: [0], add: [step('Approve the network plan', 'senior-it', 'change')], note: 'Network plan ready. Senior IT needs to approve it before anything changes.' },
      { by: LEAD, done: [3], note: 'Senior IT approved the network plan.' },
      { by: EP, done: [1], note: '12 laptops are ready, encrypted and up to date.' },
      { by: ASSET, done: [2], note: 'Equipment is in the asset register with an owner for each item.' },
      { by: LEAD, status: 'waiting_on_user', say: 'Manchester is ready: network, Wi-Fi, desks and 12 laptops. Is there anything missing?' },
      { user: 'All good, thank you. The team is online.' },
      { by: LEAD, status: 'resolved', note: 'Confirmed by the person. The set-up is documented for the next office.' },
      { by: LEAD, status: 'closed', say: 'Good to hear. I\'ll close this now.' },
    ],
  },
  senior: {
    summary: 'Laptops that have not checked in for 30 days', category: 'endpoint', priority: 'P3', itil: 'service_request',
    text: 'Team, please check every laptop that has not checked in to Intune or Jamf for 30 days or more, find out who has it, and send me a summary with what you plan to do about each one by Friday.',
    beats: [
      { by: LEAD, status: 'triaged', assignee: LEAD, note: 'A task from senior IT, so it comes straight to the Help Desk Lead.' },
      { by: LEAD, status: 'in_progress', add: [step('Find laptops with no check-in for 30 days', EP), step('Find out who has them', ASSET)], say: 'On it. The Infrastructure Engineer is finding the laptops and the Asset Manager is checking who has them.' },
      { by: EP, done: [0], note: 'Example result: 2 laptops have not checked in for 30 days.' },
      { by: ASSET, done: [1], note: 'Example result: one is a spare in the cupboard, one is with someone on leave.' },
      { by: LEAD, status: 'waiting_on_user', say: 'Example summary: 2 laptops. One is a spare, which we\'ll switch on and update. One is with someone on leave, and we\'ll check it when they\'re back. Is that OK?' },
      { user: 'Yes, that\'s fine. Thanks.' },
      { by: LEAD, status: 'resolved', note: 'Senior IT accepted the summary.' },
      { by: LEAD, status: 'closed', say: 'Thanks, I\'ll close this now.' },
    ],
  },
  issue: {
    summary: 'Outlook says "Working offline"', category: 'email-calendar', priority: 'P3', itil: 'incident',
    text: 'Outlook keeps saying Working offline and my emails are not sending.',
    beats: [
      { by: T, status: 'triaged', assignee: TECH, note: 'Triage: one person, P3, incident. There is a help article for this.' },
      { by: TECH, status: 'in_progress', note: 'Checked the help article and what the team learned last time.' },
      { by: TECH, status: 'waiting_on_user', say: 'Sorry about that. In Outlook, open the Send/Receive tab and click Work Offline so it\'s no longer highlighted. Did your emails go out?' },
      { user: 'Yes, they\'ve all been sent now. Thank you!' },
      { by: TECH, status: 'resolved', note: 'Confirmed by the person. Known fix, linked to its help article.' },
      { by: TECH, status: 'closed', say: 'Glad it\'s working. I\'ll close this now.' },
    ],
  },
};

// The demo a message belongs to, if it is word for word a demo text. Pages opened before the demos were scripted
// still send those as a normal message, and that must not become real work.
const bare = (s) => String(s ?? '').replace(/^\s*new[:\s]+/i, '').replace(/\s+/g, ' ').trim().toLowerCase();
export const demoFor = (text) => Object.keys(DEMOS).find((k) => bare(DEMOS[k].text) === bare(text)) || null;

export function createDemo({ env = {}, dataDir = null, sd, record = () => {}, office = () => {}, log = () => {}, stepMs = 3000 }) {
  let running = null; // { ticket, finished }
  let wake = () => {};
  const pause = () => new Promise((r) => { const t = setTimeout(r, stepMs); wake = () => { clearTimeout(t); r(); }; });
  // "Stop demos" in the office: kept in a file, so it holds on every device and after a restart
  const offFile = dataDir && path.join(dataDir, 'demos-off.json');
  let off = !!offFile && fs.existsSync(offFile);

  async function play(id, from, d) {
    const steps = []; let approval = null; const used = new Set();
    try {
      const [first, ...rest] = d.beats;
      // what happens in Jira, when tickets are copied there
      const jira = env.VIT_JIRA_COPY !== 'true' ? [] : [{ by: first.by, note: env.VIT_JIRA_DEMO === 'true' ? 'Jira gets a copy of this ticket, which follows it until it\'s closed.' : 'With a real ticket, Jira gets a copy at this point, which follows it until it\'s closed. A demo isn\'t copied.' }];
      for (const b of [first, ...jira, ...rest]) {
        await pause();
        if (off) {
          await tidy('The demo was stopped, so it is closed.');
          record({ ticket: id, user: from, from: 'it', text: 'The demo was stopped.' });
          break;
        }
        if (b.user) { await sd.addComment(id, { body: b.user, visibility: 'public', author: `user:${from}` }); record({ ticket: id, user: from, from: 'user', text: b.user, source: 'demo' }); continue; }
        for (const s of b.add || []) steps.push({ ...s, status: s.kind === 'change' ? 'new' : 'in_progress', approval: s.kind === 'change' ? 'asked' : null });
        for (const n of b.done || []) Object.assign(steps[n], { status: 'resolved', approval: steps[n].approval && 'approved' });
        if (b.approval) approval = { status: b.approval, approver: 'the app\'s owner' };
        await sd.updateTicket(id, { ...(b.status ? { status: b.status } : {}), ...(b.assignee ? { assignee: b.assignee } : {}), meta: { demo: { steps, approval } } });
        const body = b.say || b.note;
        await sd.addComment(id, { body, visibility: b.say ? 'public' : 'internal', author: b.by });
        if (b.say) record({ ticket: id, user: from, from: 'it', text: b.say });
        used.add(b.by);
        office({ type: 'status', agent: b.by, status: b.status === 'closed' ? 'done' : 'working', text: `Demo ${id}: ${body.length > 90 ? `${body.slice(0, 87)}…` : body}` });
      }
    } catch (e) {
      log(`demo ${id} stopped: ${e.message}`);
      await tidy().catch(() => {});
    } finally {
      for (const agent of used) office({ type: 'status', agent, status: 'idle', text: 'Waiting for the next request' });
      running = null;
    }
  }
  // a demo that was cut off (a restart) doesn't stay open on the board
  async function tidy(why = 'The demo was cut off, so it is closed.') {
    for (const t of (await sd.search({ limit: 1000 })).filter((x) => x.type === 'demo' && x.status !== 'closed')) {
      await sd.addComment(t.id, { body: why, visibility: 'internal', author: 'demo' });
      await sd.updateTicket(t.id, { status: 'closed' });
    }
  }

  return {
    tidy,
    state: () => ({ off, playing: !!running }),
    // Off: what is playing stops now, and no demo starts until they are switched on again.
    async set(value) {
      if (value && offFile) { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(offFile, JSON.stringify({ at: new Date().toISOString() })); }
      if (!value && offFile) fs.rmSync(offFile, { force: true });
      off = value;
      if (off && running) { await running.ticket; wake(); await running?.finished; }
      return { off, playing: !!running };
    },
    // Starts a demo and returns straight away. While one is playing, another press shows that one instead of adding a ticket.
    async start({ kind, from }) {
      const d = Object.hasOwn(DEMOS, kind) ? DEMOS[kind] : null;
      if (!d) throw new Error('There is no such demo');
      if (off) throw new Error('Demos are off for live testing. Type the request in your own words, or turn demos back on.');
      if (sd.name === 'jira') throw new Error('Demos only run with the built-in service desk, so they never end up in your Jira');
      if (running) return { ticket_id: (await running.ticket).id, created: false };
      running = {}; // claimed before anything is awaited, so a double tap can't make two
      let t;
      try {
        running.ticket = Promise.resolve(sd.createTicket({ type: 'demo', summary: `[Demo] ${d.summary}`, description: d.text, requester: from, channel: 'portal', priority: d.priority, category: d.category, assignee: T, meta: { itil: d.itil, doc: { none: 'Demo' }, demo: { steps: [], approval: null } } }));
        t = await running.ticket;
      } catch (e) { running = null; throw e; }
      record({ ticket: t.id, user: from, from: 'user', text: d.text, source: 'demo' });
      record({ ticket: t.id, user: from, from: 'it', text: `This is a demo (${t.id}). It plays from start to finish by itself, so you don't need to reply.` });
      office({ type: 'ticket', action: 'created', ticket: t });
      running.finished = play(t.id, from, d);
      return { ticket_id: t.id, created: true };
    },
    finished: () => running?.finished || Promise.resolve(),
  };
}
