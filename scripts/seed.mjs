// Sets up the virtual company: a fake HR source of truth (one new starter, one current employee),
// simulated Firstbase and Microsoft 365 state, and a few sample help desk tickets.
// Run with --reset to wipe data/ and start the demo again.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = path.join(root, 'data');
if (process.argv.includes('--reset')) {
  for (const sub of ['tickets.json', 'hr', 'mock', 'outbox']) fs.rmSync(path.join(data, sub), { recursive: true, force: true });
  console.log('reset data/');
}
for (const rel of ['hr/people.json', 'mock/m365.json', 'mock/okta.json', 'mock/firstbase.json', 'mock/endpoints.json', 'mock/feeds.json', 'mock/network.json', 'mock/security.json', 'assets.json']) {
  const dest = path.join(data, rel);
  if (!fs.existsSync(dest)) { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, 'data-examples', rel), dest); console.log('added', rel); }
}
const sd = createLocalBackend({ dataDir: data, kbDir: path.join(root, 'kb') });
if (!sd.search({ limit: 1 }).length) {
  const samples = [
    { summary: 'Outlook says Working offline', requester: 'sam@contoso.com', priority: 'P3', category: 'email-calendar', channel: 'email' },
    { summary: 'New phone, cannot approve sign-in', requester: 'priya@contoso.com', priority: 'P2', category: 'account-access', channel: 'teams' },
    { summary: 'How do I share a calendar with my team?', requester: 'lee@contoso.com', priority: 'P4', category: 'how-to', channel: 'portal' },
  ];
  for (const s of samples) console.log('created', sd.createTicket(s).id);
}
