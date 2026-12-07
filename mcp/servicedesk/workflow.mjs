// Runs ordered workflows (e.g. onboarding) as a parent ticket with one subtask per step.
// Steps must be finished in order; the parent is marked COMPLETE when the last step is done.
import fs from 'node:fs';
import path from 'node:path';

const DONE = ['resolved', 'closed'];
const groupOf = (s) => s.meta?.group ?? s.step;
// The current steps are every unfinished step in the lowest unfinished group (steps in one group run in parallel).
const currentSteps = (subs) => {
  const open = subs.filter((s) => !DONE.includes(s.status));
  if (!open.length) return [];
  const g = Math.min(...open.map(groupOf));
  return open.filter((s) => groupOf(s) === g);
};

export function loadTemplate(configDir, name) {
  const f = path.join(configDir, 'workflows', `${name}.json`);
  if (!fs.existsSync(f)) throw new Error(`No workflow template "${name}"`);
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

export function createWorkflowEngine(sd, configDir) {
  const describe = async (parent) => {
    const subs = await sd.listSubtasks(parent.id);
    const cur = currentSteps(subs);
    const view = (c) => ({ id: c.id, step: c.step, key: c.meta?.key, group: groupOf(c), title: c.summary, agent: c.assignee, status: c.status, instructions: c.meta?.instructions, outputs: c.meta?.outputs });
    return {
      ticket: { id: parent.id, summary: parent.summary, status: parent.status, meta: parent.meta },
      progress: `${subs.filter((s) => DONE.includes(s.status)).length}/${subs.length}`,
      complete: !cur.length,
      current_step: cur[0] ? view(cur[0]) : null,
      current_steps: cur.map(view),
      parallel: cur.length > 1,
      steps: subs.map((s) => ({ id: s.id, step: s.step, key: s.meta?.key, group: groupOf(s), title: s.summary, agent: s.assignee, status: s.status })),
    };
  };

  return {
    async start({ workflow = 'onboarding', person, requester }) {
      const tpl = loadTemplate(configDir, workflow);
      const existing = (await sd.search({ limit: 1000 })).find((t) => t.type === workflow && t.meta?.person_key === person.key);
      if (existing) return { already_started: true, ...await describe(await sd.getTicket(existing.id)) };
      const parent = await sd.createTicket({
        type: workflow,
        summary: `${tpl.title}: ${person.name}${person.last_day ? ` (last day ${person.last_day})` : person.start_date ? ` (starts ${person.start_date})` : ''}`,
        description: `Started automatically from the HR source of truth.\n${JSON.stringify(person, null, 2)}`,
        requester: requester || person.manager_email || 'hr@source-of-truth',
        priority: 'P3',
        category: 'request',
        assignee: 'onboarding-coordinator',
        meta: { person_key: person.key, person },
      });
      for (const [i, st] of tpl.steps.entries())
        await sd.createTicket({
          type: 'subtask',
          parent: parent.id,
          step: i + 1,
          summary: `[${i + 1}/${tpl.steps.length}] ${st.title}`,
          description: st.instructions,
          requester: parent.requester,
          priority: 'P3',
          category: 'request',
          assignee: st.agent,
          meta: { key: st.key, group: st.group ?? i + 1, instructions: st.instructions, outputs: st.outputs },
        });
      await sd.updateTicket(parent.id, { status: 'in_progress' });
      for (const c of currentSteps(await sd.listSubtasks(parent.id))) await sd.updateTicket(c.id, { status: 'triaged' });
      return await describe(await sd.getTicket(parent.id));
    },

    async status(parentId) {
      return await describe(await sd.getTicket(parentId));
    },

    async listActive(workflow = 'onboarding') {
      const active = (await sd.search({ limit: 1000 })).filter((t) => t.type === workflow && !DONE.includes(t.status));
      const out = [];
      for (const t of active) out.push(await describe(await sd.getTicket(t.id)));
      return out;
    },

    // Is there anything for the Onboarding Coordinator to do? `people` are the joiners and leavers HR lists now.
    // Yes when someone has no workflow yet, or an open workflow has a step that isn't blocked on a human.
    async needsPass(people = []) {
      const tickets = await sd.search({ limit: 1000 });
      const started = (p) => tickets.some((t) => t.type === (p.status === 'leaving' ? 'offboarding' : 'onboarding') && t.meta?.person_key === p.key);
      if (people.some((p) => !started(p))) return true;
      for (const t of tickets.filter((x) => ['onboarding', 'offboarding'].includes(x.type) && !DONE.includes(x.status))) {
        const cur = currentSteps(await sd.listSubtasks(t.id));
        if (!cur.length || cur.some((s) => s.status !== 'escalated')) return true;
      }
      return false;
    },

    async startStep(subtaskId) {
      const sub = await sd.getTicket(subtaskId);
      await assertCurrent(sub);
      await sd.updateTicket(subtaskId, { status: 'in_progress' });
      return await describe(await sd.getTicket(sub.parent));
    },

    async completeStep(subtaskId, { notes, outputs = {} }) {
      const sub = await sd.getTicket(subtaskId);
      await assertCurrent(sub);
      const missing = (sub.meta?.outputs || []).filter((k) => outputs[k] === undefined || outputs[k] === '');
      if (missing.length) throw new Error(`Step ${sub.step} can't be completed yet. Missing outputs: ${missing.join(', ')}`);
      await sd.addComment(subtaskId, { body: `Done. ${notes}\nOutputs: ${JSON.stringify(outputs)}`, visibility: 'internal', author: sub.assignee });
      await sd.updateTicket(subtaskId, { status: 'resolved', meta: { result: outputs } });
      await sd.updateTicket(sub.parent, { meta: outputs });
      await sd.addComment(sub.parent, { body: `Step ${sub.step} done: ${sub.summary}. ${notes}`, visibility: 'internal', author: sub.assignee });
      const nextSteps = currentSteps(await sd.listSubtasks(sub.parent));
      if (nextSteps.length) {
        for (const n of nextSteps) if (n.status === 'new') await sd.updateTicket(n.id, { status: 'triaged' });
        await sd.updateTicket(sub.parent, { status: 'in_progress' });
      } else {
        const p = await sd.getTicket(sub.parent);
        await sd.updateTicket(sub.parent, { status: 'closed', summary: p.summary.startsWith('COMPLETE') ? p.summary : `COMPLETE - ${p.summary}` });
        await sd.addComment(sub.parent, { body: `All steps finished. ${p.type === 'offboarding' ? 'Offboarding' : p.type === 'onboarding' ? 'Onboarding' : 'Workflow'} COMPLETE.`, visibility: 'internal', author: 'onboarding-coordinator' });
      }
      return await describe(await sd.getTicket(sub.parent));
    },

    async waitStep(subtaskId, { reason, approval_needed = false }) {
      const sub = await sd.getTicket(subtaskId);
      await assertCurrent(sub);
      await sd.updateTicket(subtaskId, { status: 'waiting_on_user', approval_needed });
      await sd.addComment(subtaskId, { body: `Waiting: ${reason}`, visibility: 'internal', author: sub.assignee });
      return await describe(await sd.getTicket(sub.parent));
    },

    async blockStep(subtaskId, { reason }) {
      const sub = await sd.getTicket(subtaskId);
      await assertCurrent(sub);
      await sd.updateTicket(subtaskId, { status: 'escalated', approval_needed: true });
      await sd.updateTicket(sub.parent, { status: 'escalated' });
      await sd.addComment(subtaskId, { body: `BLOCKED, needs a human: ${reason}`, visibility: 'internal', author: sub.assignee });
      return await describe(await sd.getTicket(sub.parent));
    },
  };

  async function assertCurrent(sub) {
    if (sub.type !== 'subtask' || !sub.parent) throw new Error(`${sub.id} is not a workflow step`);
    if (DONE.includes(sub.status)) throw new Error(`${sub.id} is already done`);
    const cur = currentSteps(await sd.listSubtasks(sub.parent));
    if (!cur.some((c) => c.id === sub.id))
      throw new Error(`Steps run in order. Finish ${cur.map((c) => `${c.id} (step ${c.step}: ${c.summary})`).join(' and ')} first.`);
  }
}
