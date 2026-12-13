#!/usr/bin/env node
// Service desk MCP server. One stable tool set for the agents, pluggable backend underneath.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createLocalBackend } from './backends/local.mjs';
import { createJiraBackend } from './backends/jira.mjs';
import { createWorkflowEngine } from './workflow.mjs';
import { createDocPublisher, docsDestination } from './doc-publish.mjs';
import { STANDARD, customAgents } from './agents.mjs';
import { isDemo, isWorkflow } from './conversation.mjs';
import { createIdentity } from '../integrations/lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dirs = {
  dataDir: process.env.SERVICEDESK_DATA_DIR || path.join(root, 'data'),
  kbDir: process.env.SERVICEDESK_KB_DIR || path.join(root, 'kb'),
};
const BACKENDS = {
  local: () => createLocalBackend(dirs),
  jira: () => createJiraBackend(process.env, dirs),
};
const backendName = process.env.SERVICEDESK_BACKEND || 'local';
if (!BACKENDS[backendName]) throw new Error(`Unknown SERVICEDESK_BACKEND "${backendName}"`);
const desk = BACKENDS[backendName]();
// Approvals are read from people's own replies, so nothing an agent writes here can carry a person's name.
const sd = Object.create(desk, { addComment: { value: (id, c) => {
  if (/@|^\s*user:/i.test(String(c.author || ''))) throw new Error('Comments are signed with your agent name. Only the person themselves can write as a person.');
  return desk.addComment(id, c.visibility === 'public' ? { ...c, body: docs.publicText(c.body) } : c); // people never get a file name they can't open
} } });
const configDir = process.env.VIT_CONFIG_DIR || path.join(root, 'config');
const wf = createWorkflowEngine(sd, configDir);
// fix documentation goes out through the company mailbox (Microsoft 365 or Gmail; data/outbox until live)
let mailer = null;
const docs = createDocPublisher({
  env: process.env, dataDir: dirs.dataDir, kbDir: dirs.kbDir,
  sendEmail: (m) => (mailer ||= createIdentity({ env: process.env, dataDir: dirs.dataDir, configDir })).sendTemplateEmail(m),
});

const OFFICE_URL = process.env.OFFICE_URL || 'http://localhost:4317';
function notifyOffice(event) {
  fetch(`${OFFICE_URL}/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'servicedesk', ...event }),
  }).catch(() => {}); // the office page is optional
}

const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: 'text', text: String(e.message || e) }] });
const wrap = (fn) => async (args) => {
  try {
    return ok(await fn(args));
  } catch (e) {
    return fail(e);
  }
};

const Priority = z.enum(['P1', 'P2', 'P3', 'P4']);
// ITIL (Version 5) record types, kept in meta.itil
const ItilRecord = z.enum(['incident', 'service_request', 'event', 'problem', 'known_error', 'change']);
const Status = z.enum(sd.statuses);

const server = new McpServer({ name: 'servicedesk', version: '0.1.0' });

server.registerTool(
  'servicedesk_create_ticket',
  {
    description: 'Create a new IT ticket for a real request from an end user. Never for a test, demo or example: only people raise those. Run servicedesk_search first to avoid duplicates.',
    inputSchema: {
      summary: z.string().describe('One line, in words the user would recognise'),
      requester: z.string().describe('Requester email'),
      description: z.string().optional(),
      priority: Priority.optional(),
      category: z.string().optional(),
      device: z.string().optional(),
      channel: z.enum(['teams', 'slack', 'email', 'portal', 'claude']).optional(),
      assignee: z.string().optional(),
      itil_record: ItilRecord.optional().describe('ITIL record type (skill itil-framework). Changes are raised with servicedesk_change_request instead.'),
    },
  },
  wrap(async ({ itil_record, ...a }) => {
    if (itil_record === 'change') throw new Error('Changes are raised with servicedesk_change_request, so senior IT reviews them first.');
    if (/^\W*(test|demo|example|sample|dummy)(\s+(ticket|request|issue))?\s*([:\]-]|$)/i.test(a.summary)) throw new Error('Agents don\'t raise test tickets. If a person wants to test something, they raise the ticket themselves.');
    const t = await sd.createTicket({ ...a, ...(itil_record ? { meta: { itil: itil_record } } : {}) });
    notifyOffice({ type: 'ticket', action: 'created', ticket: t });
    return t;
  })
);

server.registerTool(
  'servicedesk_get_ticket',
  { description: 'Get a ticket with all its comments.', inputSchema: { id: z.string() } },
  wrap(({ id }) => sd.getTicket(id))
);

server.registerTool(
  'servicedesk_update_ticket',
  {
    description:
      'Update ticket fields. Set approval_needed=true when a human must approve an admin change (password, MFA, licence, permission, device).',
    inputSchema: {
      id: z.string(),
      status: Status.optional(),
      priority: Priority.optional(),
      category: z.string().optional(),
      summary: z.string().optional(),
      assignee: z.string().optional(),
      device: z.string().optional(),
      approval_needed: z.boolean().optional(),
      itil_record: ItilRecord.optional().describe('ITIL record type: incident, service_request, event, problem or known_error'),
      no_doc_reason: z.string().optional().describe('Only when resolving a ticket that had no fix to document (duplicate, spam, cancelled). Recorded on the ticket.'),
    },
  },
  wrap(async ({ id, no_doc_reason, itil_record, ...patch }) => {
    const cur = await sd.getTicket(id);
    if (itil_record === 'change' && cur?.type !== 'change') throw new Error('Changes are raised with servicedesk_change_request, so senior IT reviews them first.');
    if (itil_record) patch.meta = { ...(patch.meta || {}), itil: itil_record };
    // every fix is documented: a ticket is only resolved once it links its doc (new or known fix)
    if (['resolved', 'closed'].includes(patch.status) && cur && cur.type !== 'change' && !isWorkflow(cur) && !cur.meta?.doc) {
      if (!no_doc_reason)
        throw new Error(`${id} has no fix documentation yet. Run servicedesk_document_fix first: write a new article if this fix isn't in the KB, or link the existing article if it's a known fix. If there was nothing to fix (duplicate, spam, cancelled), pass no_doc_reason.`);
      await sd.addComment(id, { body: `Resolved without fix documentation: ${no_doc_reason}`, visibility: 'internal', author: 'servicedesk' });
      patch.meta = { doc: { none: no_doc_reason } };
    }
    // a ticket with work handed to other agents closes only when every handoff is done
    if (['resolved', 'closed'].includes(patch.status) && cur && cur.type !== 'handoff') {
      const open = (await sd.listSubtasks(id)).filter((c) => c.type === 'handoff' && !['resolved', 'closed'].includes(c.status));
      if (open.length) throw new Error(`${id} still has handoffs open: ${open.map((c) => `${c.id} (${c.assignee}: ${c.summary})`).join('; ')}. It closes when they are done.`);
    }
    // a change request is approved and closed by a senior IT person (npm run approve-change, or in the service desk), never by an agent
    // once senior IT approved it, the agent who carries it out resolves it (or closes it if it turned out not to be needed)
    const approved = cur?.meta?.change?.decision === 'approved';
    if (cur?.type === 'change' && (patch.approval_needed === false || (['resolved', 'closed'].includes(patch.status) && !approved) || (patch.assignee && patch.assignee !== cur.assignee)))
      throw new Error(`${id} is a change request waiting for senior IT. Only they can approve, reassign or close it before it is approved. Leave it as it is and wait for their decision.`);
    const t = await sd.updateTicket(id, patch);
    notifyOffice({ type: 'ticket', action: 'updated', ticket: t });
    return t;
  })
);

// Every change goes to senior IT first: one change-request ticket, approval needed, assigned to them.
const CHANGE_APPROVER = process.env.CHANGE_APPROVER || 'senior-it';
server.registerTool(
  'servicedesk_change_request',
  {
    description:
      'Raise a change request for senior IT to review BEFORE anything is changed: any admin change (password, MFA, licence, group, permission, device action) ' +
      'or configuration change (Intune/Jamf profile, Wi-Fi, firewall, switch, SSO/IdP, tenant or security setting, new software or vendor). ' +
      'Creates one change ticket assigned to senior IT with approval needed and links it to the ticket it came from. Nothing is changed until a senior approves.',
    inputSchema: {
      summary: z.string().describe('One line: what should change, e.g. "Add Finance group to the VPN profile"'),
      change: z.string().describe('Exactly what would be changed, where, and by whom'),
      reason: z.string().describe('Why: the problem or request it solves'),
      systems: z.string().describe('Systems and people affected'),
      risk: z.enum(['low', 'medium', 'high']),
      rollback: z.string().describe('How to undo it if it goes wrong'),
      related_ticket: z.string().optional().describe('The ticket or project this came from'),
      requested_by: z.string().describe('Your agent name'),
      priority: Priority.optional(),
    },
  },
  wrap(async (a) => {
    const from = a.related_ticket ? await Promise.resolve().then(() => sd.getTicket(a.related_ticket)).catch(() => null) : null;
    const description = [
      `CHANGE REQUEST (needs senior IT approval before anything changes)`,
      `Change: ${a.change}`, `Reason: ${a.reason}`, `Affects: ${a.systems}`, `Risk: ${a.risk}`, `Rollback: ${a.rollback}`,
      `From: ${a.related_ticket || 'n/a'}  Raised by: ${a.requested_by}`,
    ].join('\n');
    let t = await sd.createTicket({
      summary: `Change request: ${a.summary}`, description, requester: from?.requester || 'it-team@virtual-it-team',
      priority: a.priority || (a.risk === 'high' ? 'P2' : 'P3'), category: 'change-request', assignee: CHANGE_APPROVER, type: 'change', channel: 'claude',
    });
    t = await sd.updateTicket(t.id, { approval_needed: true, meta: { itil: 'change', change: { risk: a.risk, related_ticket: a.related_ticket || null, requested_by: a.requested_by } } });
    if (from) await sd.addComment(from.id, { body: `Change request ${t.id} raised for senior IT approval: ${a.summary}. Nothing changes until they approve.`, visibility: 'internal', author: a.requested_by });
    notifyOffice({ type: 'ticket', action: 'created', ticket: t });
    return { ...t, next: `Waiting for senior IT (${CHANGE_APPROVER}). Tell the requester it's with senior IT for approval; don't make the change yourself.` };
  })
);

server.registerTool(
  'servicedesk_add_comment',
  {
    description: 'Add a comment. "public" is visible to the requester; "internal" is for IT only.',
    inputSchema: {
      id: z.string(),
      body: z.string(),
      visibility: z.enum(['public', 'internal']).default('internal'),
      author: z.string().optional(),
    },
  },
  wrap(async ({ id, ...c }) => {
    const comment = await sd.addComment(id, c);
    notifyOffice({ type: 'comment', ticketId: id, comment });
    return comment;
  })
);

server.registerTool(
  'servicedesk_search',
  {
    description: 'Search tickets by words, status and/or requester email.',
    inputSchema: {
      query: z.string().optional(),
      status: Status.optional(),
      requester: z.string().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    },
  },
  // demos aren't real requests, so they never count as a duplicate or a pattern
  wrap(async (a) => (await sd.search({ ...a, limit: 1000 })).filter((t) => !isDemo(t)).slice(0, a.limit || 20))
);

server.registerTool(
  'servicedesk_kb_search',
  { description: 'Search the IT knowledge base. Returns up to 5 best articles.', inputSchema: { query: z.string() } },
  wrap(({ query }) => sd.kbSearch(query))
);

server.registerTool(
  'servicedesk_kb_save',
  {
    description: 'Create or update a KB article (Markdown with front matter). No personal data or secrets.',
    inputSchema: { file_name: z.string(), markdown: z.string() },
  },
  wrap(({ file_name, markdown }) => sd.kbSave(file_name, markdown))
);

server.registerTool(
  'servicedesk_document_fix',
  {
    description:
      'Document the fix on a ticket before it is resolved, and put the link on the ticket. ' +
      'New fix (no KB article covers it): pass markdown (kb-authoring format). It is saved to the KB and published to the company docs destination (URL and/or email). ' +
      'Known or recurring fix: pass only file_name of the existing article; the ticket gets that article\'s link. ' +
      'No names, emails, ticket contents or secrets in the article.',
    inputSchema: {
      ticket_id: z.string(),
      file_name: z.string().describe('kebab-case of the article title, e.g. outlook-says-working-offline'),
      markdown: z.string().optional().describe('The new article. Leave out for a known fix that already has an article.'),
      published_url: z.string().optional().describe('Link to the page you already made in Notion or Confluence (see servicedesk_docs_destination). It becomes the ticket link.'),
      author: z.string().optional(),
    },
  },
  wrap(async ({ ticket_id, file_name, markdown, published_url, author }) => {
    const t = await sd.getTicket(ticket_id);
    if (!t) throw new Error(`No ticket ${ticket_id}`);
    let r;
    if (markdown) {
      if (/password\s*[:=]\s*\S|BEGIN [A-Z ]*PRIVATE KEY/i.test(markdown)) throw new Error('That article looks like it has a password or key in it. Remove it and try again.');
      const saved = await sd.kbSave(file_name, markdown);
      r = { known_fix: false, ...(await docs.publish({ file: saved.file, markdown, ticketId: ticket_id, publishedUrl: published_url })) };
    } else {
      const file = file_name.replace(/\.md$/, '') + '.md';
      const f = path.join(dirs.kbDir, file);
      if (!fs.existsSync(f)) throw new Error(`No KB article ${file}. If this fix isn't documented yet, pass markdown to write it.`);
      const title = (fs.readFileSync(f, 'utf8').match(/^title:\s*(.+)$/m) || [, file])[1].trim();
      r = { known_fix: true, file, title, link: docs.linkFor(file) };
    }
    await sd.addComment(ticket_id, { body: `${r.known_fix ? 'Known fix' : 'New fix documented'}: ${r.title}. Documentation: ${r.link}`, visibility: 'internal', author: author || 'servicedesk' });
    const upd = await sd.updateTicket(ticket_id, { meta: { doc: { file: r.file, link: r.link, known_fix: r.known_fix } } });
    notifyOffice({ type: 'ticket', action: 'updated', ticket: upd });
    return { ...r, for_the_person: docs.forPerson(r.link) };
  })
);

server.registerTool(
  'servicedesk_docs_destination',
  {
    description:
      'Where IT documentation lives in the company docs app (Notion, Confluence, Google Drive or SharePoint), as senior IT set it in Settings: ' +
      'the app, the parent space/page/folder, the IT folder path for this category, the MCP server to search it with, and the one to write the page with (Notion and Confluence only).',
    inputSchema: { category: z.string().optional().describe('Ticket category, for the sub-folder') },
  },
  wrap(async ({ category }) => docsDestination(docs.config, category))
);

// ---- Handoffs: agents pass part of a ticket to each other; the ticket closes when every part is done ----
const Agent = z.enum([...STANDARD, ...customAgents()]);
server.registerTool(
  'servicedesk_handoff',
  {
    description:
      'Hand part of a ticket to another agent, in any direction (e.g. Security Engineer -> Help Desk Tech for the user-facing follow-up, Help Desk Tech -> Endpoint Engineer for a device check). ' +
      'Creates a linked handoff task assigned to them; the listener wakes them straight away. You keep the ticket and close it once every handoff is done (the service desk refuses to close it before). ' +
      'user_facing=true makes them the person who talks to the end user on this ticket until it closes. Use servicedesk_handoff_done when you finish a handoff given to you.',
    inputSchema: {
      ticket_id: z.string(),
      from: Agent.describe('Your agent name'),
      to: Agent,
      task: z.string().describe('Exactly what they should do, what you have already done and found, and what "done" looks like'),
      user_facing: z.boolean().default(false).describe('They keep the end user updated on this ticket'),
      priority: Priority.optional(),
    },
  },
  wrap(async ({ ticket_id, from, to, task, user_facing, priority }) => {
    if (from === to) throw new Error('A handoff goes to another agent.');
    const p = await sd.getTicket(ticket_id);
    if (!p) throw new Error(`No ticket ${ticket_id}`);
    if (p.type === 'change') throw new Error(`${ticket_id} is a change request: only senior IT works on it.`);
    if (/password\s*[:=]\s*\S|\b\d{6}\b.*(mfa|code)/i.test(task)) throw new Error('No passwords or MFA codes in a handoff.');
    const root = p.type === 'handoff' && p.parent ? p.parent : p.id;
    let t = await sd.createTicket({
      summary: `Handoff from ${from}: ${task.split(/[.\n]/)[0].slice(0, 90)}`, description: `HANDOFF on ${root} from ${from} to ${to}\n\n${task}`,
      requester: p.requester, priority: priority || p.priority, category: p.category, assignee: to, type: 'handoff', parent: root, channel: p.channel,
      meta: { handoff: { from, to, task, user_facing } },
    });
    if (user_facing) await sd.updateTicket(root, { meta: { user_contact: to } });
    await sd.addComment(root, { body: `Handed to ${to} (${t.id}): ${task}`, visibility: 'internal', author: from });
    notifyOffice({ type: 'handoff', from, to, ticketId: root, handoffId: t.id, summary: task.slice(0, 140) });
    notifyOffice({ type: 'ticket', action: 'created', ticket: t });
    return { handoff: t.id, ticket: root, to, user_facing, next: `${to} is woken now. Carry on with your part; close ${root} only when every handoff is done.` };
  })
);
server.registerTool(
  'servicedesk_handoff_done',
  {
    description: 'Finish a handoff given to you: records what you did on the main ticket and wakes the agent who handed it over. Use status "returned" if you could not do it and why.',
    inputSchema: {
      handoff_id: z.string(),
      by: Agent.describe('Your agent name'),
      outcome: z.string().describe('What you did and what the other agent needs to know (no secrets)'),
      status: z.enum(['done', 'returned']).default('done'),
    },
  },
  wrap(async ({ handoff_id, by, outcome, status }) => {
    const h = await sd.getTicket(handoff_id);
    if (!h || h.type !== 'handoff') throw new Error(`${handoff_id} is not a handoff`);
    await sd.addComment(h.id, { body: `${status === 'done' ? 'Done' : 'Returned'}: ${outcome}`, visibility: 'internal', author: by });
    await sd.addComment(h.parent, { body: `Handoff ${h.id} ${status === 'done' ? 'done' : 'returned'} by ${by}: ${outcome}`, visibility: 'internal', author: by });
    const upd = await sd.updateTicket(h.id, { status: 'resolved', meta: { handoff: { ...h.meta.handoff, outcome, result: status, done_by: by } } });
    const parent = await sd.getTicket(h.parent);
    if (parent?.meta?.user_contact === by) await sd.updateTicket(h.parent, { meta: { user_contact: null } });
    const left = (await sd.listSubtasks(h.parent)).filter((c) => c.type === 'handoff' && !['resolved', 'closed'].includes(c.status));
    notifyOffice({ type: 'handoff', action: status, from: by, to: h.meta.handoff.from, ticketId: h.parent, handoffId: h.id, summary: outcome.slice(0, 140) });
    notifyOffice({ type: 'ticket', action: 'updated', ticket: upd });
    return { handoff: h.id, ticket: h.parent, back_to: h.meta.handoff.from, open_handoffs: left.map((c) => c.id), next: `${h.meta.handoff.from} is woken to carry on with ${h.parent}.` };
  })
);

// ---- The team brain: one shared memory every agent reads before working and adds to after ----
const brainDir = path.join(dirs.kbDir, 'brain');
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'lesson';
function brainLessons() {
  if (!fs.existsSync(brainDir)) return [];
  return fs.readdirSync(brainDir).filter((f) => f.endsWith('.md')).map((f) => {
    const text = fs.readFileSync(path.join(brainDir, f), 'utf8');
    const fm = (k) => (text.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [, ''])[1].trim();
    return { id: f.replace(/\.md$/, ''), file: `brain/${f}`, title: fm('title'), skill: fm('skill'), status: fm('status') || 'learned', uses: Number(fm('uses') || 1), text };
  });
}
server.registerTool(
  'servicedesk_brain_recall',
  {
    description:
      'The team brain: before working a ticket, recall what the team already knows. Searches lessons every agent has added, the KB, and similar resolved tickets (with their fix docs and handoffs). Read-only.',
    inputSchema: { query: z.string() },
  },
  wrap(async ({ query }) => {
    const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
    const score = (text) => words.reduce((s, w) => s + (text.toLowerCase().includes(w) ? 1 : 0), 0);
    const lessons = brainLessons().filter((l) => l.status !== 'retired').map((l) => ({ ...l, score: score(l.text) })).filter((l) => l.score > 0)
      .sort((a, b) => b.score - a.score || b.uses - a.uses).slice(0, 5).map(({ text, score, ...l }) => ({ ...l, lesson: text.replace(/^---[\s\S]*?---\s*/, '').slice(0, 1200) }));
    const kb = (await sd.kbSearch(query)).map(({ text, score, ...a }) => ({ ...a, link: docs.linkFor(a.file) }));
    const pastAll = await sd.search({ limit: 500 });
    const past = pastAll.filter((t) => ['resolved', 'closed'].includes(t.status) && t.type !== 'change').map((t) => ({ t, s: score(`${t.summary} ${t.category}`) }))
      .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 5)
      .map(({ t }) => ({ id: t.id, summary: t.summary, category: t.category, assignee: t.assignee, doc: t.meta?.doc?.link || null, handoff: t.meta?.handoff ? { from: t.meta.handoff.from, to: t.meta.handoff.to, outcome: t.meta.handoff.outcome } : undefined }));
    return { lessons, kb, past_tickets: past, tip: 'Use what applies. When you finish, add anything new with servicedesk_brain_learn.' };
  })
);
server.registerTool(
  'servicedesk_brain_learn',
  {
    description:
      'Add a lesson to the team brain after a ticket, so every agent knows it next time: a fix that worked, a shortcut, a gotcha, which agent to hand to, what the user needed to hear. ' +
      'If the lesson already exists it is reinforced (and your note added). A person can later promote a lesson into an agent\'s skill (npm run brain). No names, emails or secrets.',
    inputSchema: {
      title: z.string().describe('Short, like a KB title: "Phishing click: reset sessions before the password"'),
      lesson: z.string().describe('What to do or know next time, in a few lines'),
      by: Agent.describe('Your agent name'),
      skill: z.string().optional().describe('The skill this belongs in, e.g. security-alert-triage, troubleshooting-runbooks, handoffs'),
      tags: z.array(z.string()).default([]),
      ticket_id: z.string().optional(),
    },
  },
  wrap(async ({ title, lesson, by, skill, tags, ticket_id }) => {
    const all = `${title}\n${lesson}`;
    if (/password\s*[:=]\s*\S|BEGIN [A-Z ]*PRIVATE KEY|[\w.+-]+@[\w-]+\.[\w.]+/i.test(all)) throw new Error('Lessons are shared with every agent: leave out email addresses, passwords and keys.');
    fs.mkdirSync(brainDir, { recursive: true });
    const id = slug(title), f = path.join(brainDir, `${id}.md`), today = new Date().toISOString().slice(0, 10);
    const known = brainLessons().find((l) => l.id === id);
    if (known) {
      const text = fs.readFileSync(f, 'utf8').replace(/^uses:\s*\d+$/m, `uses: ${known.uses + 1}`).replace(/^updated:.*$/m, `updated: ${today}`);
      fs.writeFileSync(f, `${text.trimEnd()}\n\n- ${today} ${by}${ticket_id ? ` (${ticket_id})` : ''}: ${lesson.replace(/\n+/g, ' ')}\n`);
    } else {
      fs.writeFileSync(f, `---\ntitle: ${title.replace(/\n/g, ' ')}\nskill: ${skill || ''}\ntags: [${tags.join(', ')}]\nlearned_by: ${by}\nstatus: learned\nuses: 1\nupdated: ${today}\n---\n${lesson.trim()}\n\n## Seen on\n- ${today} ${by}${ticket_id ? ` (${ticket_id})` : ''}\n`);
    }
    if (ticket_id) await Promise.resolve(sd.addComment(ticket_id, { body: `Lesson ${known ? 'reinforced' : 'added'} in the team brain: ${title}`, visibility: 'internal', author: by })).catch(() => {});
    notifyOffice({ type: 'brain', by, title, reinforced: !!known });
    return { id, file: `brain/${id}.md`, reinforced: !!known, uses: known ? known.uses + 1 : 1 };
  })
);

// ITIL problem management: incidents that keep coming back
const STOP = new Set('a an the my i is it in on to of and for not cant can t won wont doesn does keeps keep with from at me we our again after this that be when'.split(' '));
const symptomKey = (summary) => String(summary || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)).slice(0, 3).sort().join(' ');
server.registerTool(
  'servicedesk_trends',
  {
    description: 'ITIL problem management: incidents in the last N days grouped by category and symptom, most frequent first. Groups with 3 or more are problem candidates. Read-only.',
    inputSchema: { days: z.number().int().min(1).max(90).default(14), min_count: z.number().int().min(2).max(50).default(3) },
  },
  wrap(async ({ days, min_count }) => {
    const since = Date.now() - days * 86400e3;
    const all = (await sd.search({ limit: 500 })).filter((t) => !t.parent && !['change', 'project', 'workflow', 'subtask'].includes(t.type) && !['problem', 'known_error', 'service_request', 'change'].includes(t.meta?.itil) && Date.parse(t.created_at) >= since);
    const groups = new Map();
    for (const t of all) {
      const k = `${t.category || 'uncategorised'}|${symptomKey(t.summary)}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    }
    const out = [...groups.entries()].map(([k, ts]) => ({ category: k.split('|')[0], symptom: k.split('|')[1], count: ts.length, tickets: ts.map((t) => ({ id: t.id, summary: t.summary, status: t.status, priority: t.priority })) }))
      .sort((a, b) => b.count - a.count);
    const problems = (await sd.search({ limit: 500 })).filter((t) => ['problem', 'known_error'].includes(t.meta?.itil) && !['resolved', 'closed'].includes(t.status)).map((t) => ({ id: t.id, summary: t.summary, itil: t.meta.itil }));
    return { days, incidents: all.length, candidates: out.filter((g) => g.count >= min_count), other_groups: out.filter((g) => g.count < min_count).slice(0, 10), open_problems: problems };
  })
);

// ---- Workflows (onboarding etc.): a parent ticket with ordered subtasks, one per step ----
const wfNotify = (r, action) => {
  notifyOffice({ type: 'workflow', action, workflow: r });
  if (r.current_step) notifyOffice({ type: 'status', agent: r.current_step.agent, status: r.current_step.status === 'waiting_on_user' ? 'meeting' : r.current_step.status === 'escalated' ? 'problem' : 'briefing', text: `${r.ticket.id}: ${r.current_step.title}` });
  return r;
};
const Person = z.object({
  key: z.string().describe('Stable id from the HR source of truth'),
  name: z.string(),
  start_date: z.string().optional(),
  last_day: z.string().optional(),
  manager_email: z.string().optional(),
}).passthrough();

server.registerTool(
  'workflow_start',
  {
    description: 'Start a workflow ("onboarding" or "offboarding") for a person from the HR source of truth. Creates the parent ticket and one subtask per step, in order. Safe to call twice: returns the existing one.',
    inputSchema: { workflow: z.string().default('onboarding'), person: Person, requester: z.string().optional() },
  },
  wrap(async (a) => wfNotify(await wf.start(a), 'started'))
);
server.registerTool(
  'workflow_list_active',
  { description: 'List open workflows with their current step, assigned agent and instructions.', inputSchema: { workflow: z.string().default('onboarding') } },
  wrap(({ workflow }) => wf.listActive(workflow))
);
server.registerTool(
  'workflow_status',
  { description: 'Show a workflow ticket: progress, current step and all steps.', inputSchema: { id: z.string() } },
  wrap(({ id }) => wf.status(id))
);
server.registerTool(
  'workflow_start_step',
  { description: 'Mark the current step as in progress. Only the current step can be started.', inputSchema: { step_id: z.string() } },
  wrap(async ({ step_id }) => wfNotify(await wf.startStep(step_id), 'step_started'))
);
server.registerTool(
  'workflow_complete_step',
  {
    description: "Complete the current step. Every output the step lists must be given. The next step becomes ready; after the last step the workflow is marked COMPLETE.",
    inputSchema: { step_id: z.string(), notes: z.string(), outputs: z.record(z.any()).default({}) },
  },
  wrap(async ({ step_id, notes, outputs }) => wfNotify(await wf.completeStep(step_id, { notes, outputs }), 'step_done'))
);
server.registerTool(
  'workflow_wait_step',
  { description: 'Leave the current step waiting (for the new starter, a supplier, or an approval). The next run will check again.', inputSchema: { step_id: z.string(), reason: z.string(), approval_needed: z.boolean().default(false) } },
  wrap(async ({ step_id, ...r }) => wfNotify(await wf.waitStep(step_id, r), 'step_waiting'))
);
server.registerTool(
  'workflow_block_step',
  { description: 'Block the current step because a human must fix something (missing HR data, supplier error). Flags the ticket for approval.', inputSchema: { step_id: z.string(), reason: z.string() } },
  wrap(async ({ step_id, reason }) => wfNotify(await wf.blockStep(step_id, { reason }), 'step_blocked'))
);

await server.connect(new StdioServerTransport());
