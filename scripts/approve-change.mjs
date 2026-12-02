#!/usr/bin/env node
// Senior IT's decision on a change request. Agents can't approve, reassign or close change requests; people use this
// (or the same fields in Jira). Nothing is changed in any system by this script: it records the decision on the ticket.
//   npm run approve-change -- HD-1042 --by "Alex Morgan"                 approve
//   npm run approve-change -- HD-1042 --by "Alex Morgan" --reject "why"  reject
//   npm run approve-change -- --list                                     what's waiting
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readEnv } from './connect.mjs';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createJiraBackend } from '../mcp/servicedesk/backends/jira.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...(fs.existsSync(path.join(root, '.env')) ? readEnv(fs.readFileSync(path.join(root, '.env'), 'utf8')) : {}), ...process.env };
const dirs = { dataDir: env.SERVICEDESK_DATA_DIR || path.join(root, 'data'), kbDir: path.join(root, 'kb') };
const sd = (env.SERVICEDESK_BACKEND || 'local') === 'jira' ? createJiraBackend(env, dirs) : createLocalBackend(dirs);
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const notify = (event) => fetch(`${env.OFFICE_URL || 'http://localhost:4317'}/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(event) }).catch(() => {});

if (args.includes('--list') || !args.length) {
  const open = (await sd.search({ limit: 100 })).filter((t) => t.type === 'change' && t.approval_needed && !['resolved', 'closed'].includes(t.status));
  if (!open.length) console.log('No change requests waiting.');
  for (const t of open) console.log(`${t.id}  ${t.priority}  ${t.summary}  (raised ${t.created_at.slice(0, 10)})`);
  process.exit(0);
}
const id = args.find((a) => /^[A-Z]+-\d+$/.test(a));
const by = opt('--by');
const reject = opt('--reject');
if (!id || !by) { console.error('Usage: npm run approve-change -- <ticket id> --by "Your name" [--reject "reason"]'); process.exit(1); }
const t = await sd.getTicket(id);
if (t.type !== 'change') { console.error(`${id} isn't a change request.`); process.exit(1); }
const at = new Date().toISOString();
const updated = await sd.updateTicket(id, reject
  ? { approval_needed: false, status: 'closed', meta: { change: { ...(t.meta?.change || {}), decision: 'rejected', decided_by: by, decided_at: at, reason: reject } } }
  : { approval_needed: false, status: 'in_progress', meta: { change: { ...(t.meta?.change || {}), decision: 'approved', decided_by: by, decided_at: at } } });
await sd.addComment(id, { body: reject ? `Rejected by ${by}: ${reject}` : `Approved by ${by}. Go ahead with the change as described, then resolve this ticket.`, visibility: 'internal', author: by });
const from = t.meta?.change?.related_ticket;
if (from) await Promise.resolve().then(() => sd.addComment(from, { body: `Change request ${id} ${reject ? `was rejected by ${by}: ${reject}` : `was approved by ${by}`}.`, visibility: 'internal', author: by })).catch(() => {});
await notify({ type: 'ticket', action: reject ? 'change rejected' : 'change approved', ticket: updated });
console.log(`${id} ${reject ? 'rejected' : 'approved'} by ${by}.`);
