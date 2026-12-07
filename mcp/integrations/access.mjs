// Access requests: someone asks for an app or group, their approver says yes, then it's granted.
// Guardrails live here, not in the agent's prompt:
//  - only items in config/requestable-access.json, and apps the team released (mcp/integrations/apps.mjs), can be requested
//  - the approver is the app's owner, the requester's manager from HR, or a named person; never the requester
//  - access is only granted after the approver's own reply on the ticket says approve
import { now } from './lib.mjs';
import { requestableItems, logAccess } from './apps.mjs';

export const APPROVE = /\b(approve[ds]?|yes|ok|okay|go ahead|granted?)\b/i;
export const REJECT = /\b(reject(ed)?|deny|denied|decline[ds]?|no|not approved?)\b/i;
export const decide = (text) => (REJECT.test(text) ? 'rejected' : APPROVE.test(text) ? 'approved' : null);

export function createAccess({ configDir, dataDir, sd, idp, hr }) {
  const items = () => requestableItems({ configDir, dataDir });
  const find = (name) => {
    const n = String(name || '').trim().toLowerCase();
    const it = items().find((x) => x.name.toLowerCase() === n);
    if (!it) throw new Error(`"${name}" isn't on the requestable list (config/requestable-access.json). Options: ${items().map((x) => x.name).join(', ') || 'none yet'}. An app that isn't here yet is proposed to senior IT with app_propose.`);
    return it;
  };
  const groupFor = (it) => ({ name: it.group_name || it.name, id: idp.provider === 'okta' ? it.okta_group_id : it.m365_group_id });

  // Approver's verdict, read from their own replies on the ticket after the request was sent.
  function verdict(t) {
    const ap = t.meta?.approval;
    if (!ap) return { status: 'none' };
    if (['granted', 'rejected'].includes(ap.status)) return { status: ap.status };
    const theirs = (t.comments || []).filter((c) => (c.author === `user:${ap.approver}` || c.author === ap.approver) && c.at >= ap.asked_at);
    for (const c of theirs.slice().reverse()) { const d = decide(c.body); if (d) return { status: d, by: ap.approver, at: c.at, said: c.body }; }
    return { status: 'pending', approver: ap.approver };
  }

  return {
    listRequestable: () => items().map(({ name, type, description, approver }) => ({ name, type, description, approver })),

    async requestApproval({ ticket_id, requester, access }) {
      const it = find(access);
      const person = hr.getPerson(requester);
      let approver = (it.approver === 'manager' ? person.manager_email : it.approver || '').toLowerCase();
      if (it.governed) {
        let owner = null; try { owner = hr.getPerson(approver); } catch {}
        if (owner?.status !== 'active') throw new Error(`${approver} owns ${it.name} but isn't active in HR. Name a new owner with app_request_owner_change before anyone is given access.`);
        // owners can't approve themselves: their own request goes to their manager
        if (approver === String(person.work_email).toLowerCase()) approver = String(person.manager_email || '').toLowerCase();
      }
      if (!approver) throw new Error(`${person.name} has no manager in HR, so nobody can approve this. Ask a human to set the manager or approve it.`);
      if (approver === String(person.work_email).toLowerCase()) throw new Error('The approver is the requester. A human must approve this one.');
      const t = await sd.getTicket(ticket_id);
      if (t.meta?.approval && !['granted', 'rejected'].includes(t.meta.approval.status)) return { already_requested: true, ...t.meta.approval };
      const approval = { access: it.name, type: it.type, requester: person.work_email, approver, status: 'pending', asked_at: now() };
      await sd.updateTicket(ticket_id, { status: 'waiting_on_user', meta: { approval } });
      await sd.addComment(ticket_id, { body: `Access request: ${it.name} for ${person.work_email}. Approval asked from ${approver}.`, visibility: 'internal', author: 'help-desk-access-manager' });
      return { ...approval, note: 'The approver is messaged automatically and asked to reply approve or reject. You will be woken up when they answer.' };
    },

    async approvalStatus({ ticket_id }) {
      const t = await sd.getTicket(ticket_id);
      return { ...(t.meta?.approval || {}), ...verdict(t) };
    },

    async grant({ ticket_id }) {
      const t = await sd.getTicket(ticket_id);
      const ap = t.meta?.approval;
      if (!ap) throw new Error('No access request on this ticket. Call access_request_approval first.');
      const v = verdict(t);
      if (v.status === 'granted') return { already_granted: true, ...ap };
      if (v.status !== 'approved') throw new Error(`Not approved (status: ${v.status}). Access is only granted after ${ap.approver} replies approve.`);
      const result = await idp.addToGroup(ap.requester, groupFor(find(ap.access)));
      const done = { ...ap, status: 'granted', approved_by: v.by, approved_at: v.at, granted_at: now(), result: result.result };
      await sd.updateTicket(ticket_id, { approval_needed: false, meta: { approval: done } });
      if (dataDir) logAccess(dataDir, { access: ap.access, person: ap.requester, approved_by: v.by, ticket: ticket_id, result: result.result });
      await sd.addComment(ticket_id, { body: `Granted ${ap.access} to ${ap.requester} (${result.result}). Approved by ${v.by}: "${v.said}"`, visibility: 'internal', author: 'help-desk-access-manager' });
      return done;
    },

    async reject({ ticket_id }) {
      const t = await sd.getTicket(ticket_id);
      const v = verdict(t);
      if (v.status !== 'rejected') throw new Error(`The approver hasn't rejected it (status: ${v.status}).`);
      const done = { ...t.meta.approval, status: 'rejected', rejected_by: v.by, rejected_at: v.at };
      await sd.updateTicket(ticket_id, { meta: { approval: done } });
      return done;
    },
    verdict,
  };
}
