// Changes in the real Microsoft Entra: asked for, approved by senior IT, then done exactly as approved.
// The change request holds the exact action (with Microsoft's ids). apply() takes only the change number,
// so there is nothing for an agent to alter between the approval and the change.
import fs from 'node:fs';
import path from 'node:path';
import { logAccess } from '../integrations/apps.mjs';

const ACTIONS = ['create_group', 'add_member', 'remove_member', 'delete_group'];
export function createChanges({ dataDir, entra, naming, sd, raiseChange, finish }) {
  // groups that sign people in to this office are changed by a person, never by the team
  const officeGroup = (id) => { try { return fs.readFileSync(path.join(dataDir, 'sso.json'), 'utf8').toLowerCase().includes(String(id).toLowerCase()); } catch { return false; } };
  function usable(g, name) {
    if (!g) throw new Error(`There's no group called "${name}" in Entra.`);
    if (officeGroup(g.id)) throw new Error(`${g.displayName} decides who can sign in to the Virtual IT Team. Only a person changes it, in Entra.`);
    if (g.isAssignableToRole) throw new Error(`${g.displayName} can give admin roles. Only a person changes it, in Entra.`);
    if ((g.groupTypes || []).includes('DynamicMembership')) throw new Error(`${g.displayName} fills itself from a rule, so people can't be added or removed by hand.`);
    if (g.onPremisesSyncEnabled) throw new Error(`${g.displayName} is synced from the local Active Directory. It has to be changed there.`);
    return g;
  }
  const must = async (who) => { const u = await entra.findUser(who); if (!u) throw new Error(`${who} isn't in Entra.`); return u; };

  return {
    async request({ ticket_id, action, group, person, owner, description, reason }) {
      if (!ACTIONS.includes(action)) throw new Error(`action is ${ACTIONS.join(', ')}`);
      const same = (await sd.search({ limit: 500 })).find((t) => t.type === 'change' && t.meta?.change?.kind === 'microsoft' && !t.meta.change.applied_at && t.meta.change.decision !== 'rejected' && t.meta.change.do.action === action && t.meta.change.do.group.toLowerCase() === group.toLowerCase() && (action === 'create_group' || t.meta.change.do.asked_for === person));
      if (same) return { already_raised: true, change: same.id, decision: same.meta.change.decision || 'waiting for senior IT' };
      let what, lines, risk, rollback;
      if (action === 'create_group') {
        const n = naming.check(group, 'group');
        if (!n.ok) throw new Error(`"${group}" doesn't follow the naming rules. Use "${n.suggestion}".`);
        if (await entra.findGroup(group)) throw new Error(`${group} already exists in Entra.`);
        const o = owner ? await must(owner) : null;
        what = { action, group, description: description || '', owner_id: o?.id || null, owner: o?.sign_in || null };
        lines = [`Change: create the security group ${group} in Microsoft Entra.`, `Owner in Entra: ${o ? `${o.name} (${o.sign_in}). An owner can add and remove people in Entra directly.` : 'none'}`, 'Nobody is added by this change.'];
        risk = 'low'; rollback = 'a person deletes the empty group';
      } else if (action === 'delete_group') {
        const g = usable(await entra.findGroup(group), group), m = await entra.members(g.id);
        what = { action, group: g.displayName, group_id: g.id, members: m.people.length };
        lines = [`Change: delete the group ${g.displayName} (id ${g.id}) in Microsoft Entra.`, `It has ${m.people.length}${m.more ? '+' : ''} member(s)${m.people.length ? `: ${m.people.slice(0, 10).map((x) => x.email).join(', ')}${m.people.length > 10 ? ', ...' : ''}. They lose whatever access the group gives them` : ''}.`];
        risk = m.people.length ? 'high' : 'medium'; rollback = 'restore it in Entra admin center > Groups > Deleted groups within 30 days (members and owners come back with it)';
      } else {
        const g = usable(await entra.findGroup(group), group), u = await must(person);
        const adding = action === 'add_member';
        what = { action, group: g.displayName, group_id: g.id, person: u.sign_in, person_id: u.id, asked_for: person };
        lines = [`Change: ${adding ? 'add' : 'remove'} ${u.name} (${u.sign_in}) ${adding ? 'to' : 'from'} the group ${g.displayName} in Microsoft Entra.`];
        risk = 'medium'; rollback = adding ? 'take them out again' : 'add them back';
      }
      const summary = action === 'create_group' ? `Create the Entra group ${group}` : action === 'delete_group' ? `Delete the Entra group ${what.group}` : `${action === 'add_member' ? 'Add' : 'Remove'} ${what.person} ${action === 'add_member' ? 'to' : 'from'} ${what.group} in Entra`;
      const c = await raiseChange({ ticket: ticket_id, risk, summary, bind: { kind: 'microsoft', do: what }, lines: ['THIS IS REAL: it changes your Microsoft Entra, not the simulation.', ...lines, `Reason: ${reason}`, `Rollback: ${rollback}`] });
      return { change: c.id, next: `Waiting for senior IT. You are woken when they decide; then run ms_apply_change with ${c.id}.` };
    },

    async apply({ change_id }) {
      const t = await sd.getTicket(change_id), c = t.meta?.change;
      if (t.type !== 'change' || c?.kind !== 'microsoft') throw new Error(`${change_id} isn't a Microsoft change. Raise one with ms_request_change.`);
      if (c.decision !== 'approved') throw new Error(c.decision === 'rejected' ? `Senior IT rejected ${change_id}${c.reason ? `: ${c.reason}` : ''}.` : `Senior IT hasn't decided ${change_id} yet.`);
      if (c.applied_at) return { already_done: true, at: c.applied_at, result: c.result };
      const d = c.do; let result, id = d.group_id;
      if (d.action === 'create_group') {
        const there = await entra.findGroup(d.group); // run twice, or made by hand in the meantime: never make a second one
        id = there ? there.id : (await entra.createGroup({ name: d.group, description: `${d.description ? `${d.description}. ` : ''}Created by the Virtual IT Team, change ${change_id}.`, owner_id: d.owner_id })).id;
        result = there ? 'already existed, nothing created' : 'created';
      } else if (d.action === 'delete_group') {
        const g = await entra.getGroupOrNull(d.group_id); // gone already (run twice, or deleted by hand): nothing to do
        if (g) usable(g, d.group); // checked again: it may have changed since the approval
        result = g ? await entra.deleteGroup(d.group_id) : 'already gone, nothing deleted';
      } else {
        usable(await entra.getGroup(d.group_id), d.group); // checked again: it may have changed since the approval
        result = await entra[d.action === 'add_member' ? 'addMember' : 'removeMember'](d.group_id, d.person_id);
      }
      await sd.updateTicket(change_id, { meta: { change: { ...c, applied_at: new Date().toISOString(), result, group_id: id } } });
      if (d.action === 'add_member') logAccess(dataDir, { access: d.group, person: d.person, approved_by: c.decided_by, ticket: change_id, result: `${result} (Entra)` });
      const said = d.action === 'create_group' || d.action === 'delete_group' ? `${d.group}: ${result} in Microsoft Entra.` : `${d.person} ${result} (${d.group}, Microsoft Entra).`;
      await finish(change_id, said);
      if (c.related_ticket) await sd.addComment(c.related_ticket, { body: `${said} Approved by ${c.decided_by} on ${change_id}.`, visibility: 'internal', author: 'help-desk-access-manager' });
      return { done: true, real: true, ...d, group_id: id, result };
    },
  };
}
