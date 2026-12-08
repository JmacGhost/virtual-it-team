import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createGateway } from '../chat/gateway.mjs';

test('chat: a reply that names a ticket goes on that ticket, not on the newest one', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-reply-'));
  const sd = createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') });
  const gw = createGateway({ env: {}, sd, dataDir: d });
  const say = async (text, from = 'maya@contoso.com') => (await gw.handleInbound({ from, text, source: 'chat-page' })).ticket.id;
  const outlook = await say('new: Outlook is offline'), other = await say('new: Printer', 'sam@contoso.com'), figma = await say('new: Figma please');
  const digits = outlook.split('-')[1];

  for (const s of [`${outlook} it worked`, `hd${digits} it worked`, `It worked (hd ${digits})`]) assert.equal(await say(s), outlook, s);
  const last = sd.getTicket(outlook).comments.at(-1);
  assert.deepEqual([last.visibility, last.author], ['public', 'user:maya@contoso.com'], 'so it reaches Jira as the customer\'s reply');

  assert.equal(await say('Thanks'), figma, 'no number: the newest one, as before');
  assert.equal(await say(`${other} is mine too`), figma, 'somebody else\'s ticket is never touched');
  assert.equal(sd.getTicket(other).comments.length, 0);
  assert.equal(await say(`${outlook} and ${figma} both work`), figma, 'two named: not guessed');
  assert.equal(await say('Windows 11 and Office 365'), figma);
  assert.ok(![outlook, figma].includes(await say(`new: the same as ${outlook} on my other laptop`)));

  sd.updateTicket(outlook, { status: 'closed' });
  assert.equal(await say(`${outlook} it stopped again`), outlook);
  assert.equal(sd.getTicket(outlook).status, 'in_progress', 'a reply reopens it');
});
