// Questions for the IT team from the chat ("Ask without a ticket"): what the Helpdesk Lead is told. Senior IT get the
// team's rules and the files they come from; everyone else gets a plain helpdesk answer, using only their own HR record.

/** the asker's own HR record (never anyone else's): enough to answer "what's my email / manager / department" */
export function ownRecord(hr, email) {
  const e = String(email || '').trim().toLowerCase();
  if (!e.includes('@')) return null;
  let p;
  try { p = hr.getPerson(e); } catch { return null; }
  if (String(p.work_email || '').toLowerCase() !== e) return null; // only an exact match on their own work email
  let manager = p.manager_email || '';
  try { if (p.manager_email) manager = `${hr.getPerson(p.manager_email).name} (${p.manager_email})`; } catch { /* keep the email */ }
  return { name: p.name, work_email: p.work_email, job_title: p.job_title, department: p.department, manager, country: p.country, start_date: p.start_date, status: p.status };
}
export function askPrompt(q, { senior = false, me = null } = {}) {
  const head = `${q.user} is asking the IT team a question in the IT Help chat. This is only a question: do not create, change or comment on any ticket, and don't take any action.\n`;
  const rec = me ? `\nTheir own record in HR, the source of truth (use it to answer questions about themselves; it is theirs, so you can tell them what's in it): ${JSON.stringify(me)}\n` : '';
  if (senior) {
    return head + 'They are senior IT. Answer from the team\'s own rules and data: CLAUDE.md, ITIL.md, the agents in .claude/agents, the skills in .claude/skills, config/, kb/ and, if it helps, a read-only search of the service desk. ' +
      'Reply in plain language: the answer first, in two to five short sentences or a short list. Name the file the rule comes from. ' +
      'If the team has no rule for it, say so plainly, say what happens today instead, and who would decide (senior IT). No greeting, no sign-off.\n' + rec +
      `\nQuestion: ${q.question.slice(0, 2000)}`;
  }
  return head + 'They are a member of staff, not IT. Answer the way a friendly, competent helpdesk would: plain words, the answer first, one to four short sentences. ' +
    'Use the knowledge base (kb/), their HR record below and, if it helps, a read-only search of the service desk. Never mention internal files, rules, agent names or how the team works inside. ' +
    'If the answer is in their HR record, just give it. If it needs something done (access, a change, a fix, a new account), say in one sentence what will happen and invite them to raise it as a ticket ("Raise a ticket" in this chat), with what to include. ' +
    'Never reveal anything about other people. If you don\'t know, say so and offer a ticket. No greeting, no sign-off.\n' + rec +
    `\nQuestion: ${q.question.slice(0, 2000)}`;
}
