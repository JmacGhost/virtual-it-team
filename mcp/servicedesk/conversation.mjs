// Two-way ticket conversations: who said what last, and which tickets need the team to act.
// Works with any service desk backend (local or Jira).
//
// A comment counts as the user's when it came from chat (author "user:<email>"), was written by the
// requester, or (Jira) was typed straight into Jira without the agents' "[public][agent]" tag.

import { customAgents } from './agents.mjs';

export const OPEN = ['new', 'triaged', 'in_progress', 'waiting_on_user', 'escalated', 'resolved'];
const WORKERS = ['help-desk-tech', 'help-desk-lead', 'help-desk-access-manager', 'it-asset-manager', 'onboarding-coordinator', 'people-tech'];

export const isUserComment = (c, t) =>
  c.from_user === true || String(c.author || '').startsWith('user:') || (!!t.requester && c.author === t.requester);

// The user's newest message, if the team hasn't publicly answered it yet.
export function pendingUserReply(t) {
  const cs = t.comments || [];
  let lastUser = -1, lastAgentPublic = -1;
  cs.forEach((c, i) => {
    if (isUserComment(c, t)) lastUser = i;
    else if (c.visibility === 'public') lastAgentPublic = i;
  });
  return lastUser > lastAgentPublic ? cs[lastUser] : null;
}

// A note senior IT added on the ticket (author "senior-it:<email>") that no agent has acted on since.
export const isSeniorNote = (c) => String(c.author || '').startsWith('senior-it:');
export function pendingSeniorNote(t) {
  const cs = t.comments || [];
  let lastNote = -1, lastAgent = -1;
  cs.forEach((c, i) => {
    if (isSeniorNote(c)) lastNote = i;
    else if (!isUserComment(c, t)) lastAgent = i;
  });
  return lastNote > lastAgent ? cs[lastNote] : null;
}

// Agent replies the user hasn't been sent yet (for chat delivery). `since` is an ISO time.
export const undeliveredAgentReplies = (t, since) =>
  (t.comments || []).filter((c) => c.visibility === 'public' && !isUserComment(c, t) && (!since || c.at > since));

// change requests are for senior IT (people), so the agents don't triage or answer them
export const isDemo = (t) => t?.type === 'demo'; // an example from the chat, played by a script (chat/demo.mjs)
export const isWorkflow = (t) => isDemo(t) || !!t.parent || !!t.meta?.person_key || ['workflow', 'onboarding', 'offboarding', 'subtask', 'project', 'change'].includes(t.type);

// Looks at the service desk once and returns the jobs to run:
//   { kind: 'new', ticket }   a ticket nobody has looked at -> Helpdesk Triage
//   { kind: 'reply', ticket, comment, agent }  the user answered -> the agent who owns the ticket
// `state` = { tickets: [ids already triaged], replies: { [id]: at of the last reply already handed out } }
export async function findTicketWork(sd, state, { limit = 100 } = {}) {
  const jobs = [];
  const all = (await sd.search({ limit })).filter((t) => !isWorkflow(t));
  for (const t of all) {
    if (t.status === 'new' && !state.tickets.includes(t.id)) { jobs.push({ kind: 'new', ticket: t }); continue; }
    if (!OPEN.includes(t.status) || t.status === 'new') continue;
    if (t.comment_count === 0) continue;
    const full = await sd.getTicket(t.id);
    const c = pendingUserReply(full) || pendingSeniorNote(full);
    if (!c || (state.replies[t.id] && c.at <= state.replies[t.id])) continue;
    jobs.push({ kind: 'reply', ticket: full, comment: c, agent: [full.meta?.user_contact, full.assignee].find((a) => WORKERS.includes(a) || customAgents().includes(a)) || 'help-desk-tech' });
  }
  return jobs;
}
