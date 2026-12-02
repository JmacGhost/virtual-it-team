import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vit-'));

test('ticket lifecycle', () => {
  const d = tmp();
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const t = sd.createTicket({ summary: 'Printer offline', requester: 'a@x.com', category: 'device' });
  assert.equal(t.id, 'HD-1001');
  assert.equal(t.status, 'new');
  sd.updateTicket(t.id, { status: 'in_progress', approval_needed: true });
  sd.addComment(t.id, { body: 'Checked queue', visibility: 'internal' });
  const g = sd.getTicket(t.id);
  assert.equal(g.status, 'in_progress');
  assert.equal(g.approval_needed, true);
  assert.equal(g.comments.length, 1);
  assert.equal(sd.search({ query: 'printer' }).length, 1);
  assert.equal(sd.search({ requester: 'b@x.com' }).length, 0);
  assert.throws(() => sd.updateTicket(t.id, { status: 'bogus' }));
  assert.throws(() => sd.getTicket('HD-9'));
});

test('kb save and search', () => {
  const d = tmp();
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  assert.deepEqual(sd.kbSave('VPN Won\'t Connect', '---\ntitle: VPN will not connect\n---\nvpn steps'), { file: 'vpn-won-t-connect.md' });
  assert.equal(sd.kbSearch('vpn')[0].title, 'VPN will not connect');
  assert.equal(sd.kbSave('../../etc/passwd', 'x').file, 'etc-passwd.md');
});
