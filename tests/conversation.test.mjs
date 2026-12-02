import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { findTicketWork, pendingUserReply } from '../mcp/servicedesk/conversation.mjs';
import { createGateway } from '../chat/gateway.mjs';

function desk() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-chat-'));
  return { d, sd: createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') }) };
}
const fresh = () => ({ tickets: [], replies: {} });

test('conversation: new ticket, agent asks, user replies, agent is woken once', async () => {
  const { sd } = desk();
  const t = sd.createTicket({ summary: 'Outlook offline', requester: 'sam@contoso.com' });
  let jobs = await findTicketWork(sd, fresh());
  assert.deepEqual(jobs.map((j) => j.kind), ['new']);

  const state = { tickets: [t.id], replies: {} };
  sd.updateTicket(t.id, { status: 'waiting_on_user', assignee: 'help-desk-tech' });
  sd.addComment(t.id, { body: 'Is the Working offline button on?', visibility: 'public', author: 'help-desk-tech' });
  sd.addComment(t.id, { body: 'checking logs', visibility: 'internal', author: 'help-desk-tech' });
  assert.equal(pendingUserReply(sd.getTicket(t.id)), null);
  assert.equal((await findTicketWork(sd, state)).length, 0);

  sd.addComment(t.id, { body: 'Yes it was on, turned it off, still stuck', visibility: 'public', author: 'user:sam@contoso.com' });
  jobs = await findTicketWork(sd, state);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].kind, 'reply');
  assert.equal(jobs[0].agent, 'help-desk-tech');
  state.replies[t.id] = jobs[0].comment.at;
  assert.equal((await findTicketWork(sd, state)).length, 0, 'same reply is not handed out twice');

  sd.addComment(t.id, { body: 'Try restarting Outlook.', visibility: 'public', author: 'help-desk-tech' });
  assert.equal(pendingUserReply(sd.getTicket(t.id)), null);
  // a resolved ticket the user says is still broken comes back
  sd.updateTicket(t.id, { status: 'resolved' });
  await new Promise((r) => setTimeout(r, 5));
  sd.addComment(t.id, { body: 'still broken', visibility: 'public', author: 'user:sam@contoso.com' });
  assert.equal((await findTicketWork(sd, state)).length, 1);
  sd.updateTicket(t.id, { status: 'closed' });
  assert.equal((await findTicketWork(sd, state)).length, 0);
});

test('gateway: message opens a ticket, follow-ups join it, team replies go back to the user and webhooks', async () => {
  const { d, sd } = desk();
  const posts = [];
  const fetchImpl = async (url, init) => { posts.push([new URL(url).host, JSON.parse(init.body)]); return { ok: true, status: 200 }; };
  const env = { OUTGOING_WEBHOOKS: 'https://hooks.slack.com/services/x, https://prod-1.westeurope.logic.azure.com/workflows/y, https://tool.example.com/hook' };
  const gw = createGateway({ env, sd, dataDir: d, fetchImpl });

  const a = await gw.handleInbound({ from: 'Sam@Contoso.com', text: 'My VPN keeps dropping. Since this morning.', source: 'webhook' });
  assert.equal(a.created, true);
  assert.equal(a.ticket.summary, 'My VPN keeps dropping');
  assert.equal(a.ticket.requester, 'sam@contoso.com');
  assert.equal(posts.length, 3);
  assert.match(posts[0][1].text, /HD-1001 opened/);
  assert.equal(posts[1][1].to, 'sam@contoso.com');
  assert.equal(posts[2][1].event, 'ticket.created');

  const b = await gw.handleInbound({ from: 'sam@contoso.com', text: 'It happens on home Wi-Fi only' });
  assert.equal(b.created, false);
  assert.equal(b.ticket.id, a.ticket.id);
  const old = sd.createTicket({ summary: 'Old ticket raised in the portal', requester: 'pat@contoso.com' });
  const p = await gw.handleInbound({ from: 'pat@contoso.com', text: 'Password not working' });
  assert.equal(p.created, true, 'a chat message does not land on an unrelated portal ticket');
  const p2 = await gw.handleInbound({ from: 'pat@contoso.com', text: 'any update?', ticket_id: old.id });
  assert.equal(p2.ticket.id, old.id);
  assert.ok(sd.getTicket(old.id).meta.chat, 'replies on that ticket now go back to the chat');
  const c = await gw.handleInbound({ from: 'sam@contoso.com', text: 'new: printer jammed' });
  assert.equal(c.created, true);
  await assert.rejects(gw.handleInbound({ from: 'not-an-email', text: 'x' }), /email/);

  await new Promise((r) => setTimeout(r, 5));
  sd.addComment(a.ticket.id, { body: 'internal note', visibility: 'internal', author: 'help-desk-tech' });
  sd.addComment(a.ticket.id, { body: 'Hi Sam, please try the VPN on your phone hotspot.', visibility: 'public', author: 'help-desk-tech' });
  posts.length = 0;
  assert.equal(await gw.deliverReplies(), 1);
  assert.equal(posts.length, 3);
  assert.equal(await gw.deliverReplies(), 0, 'each reply is delivered once');
  const transcript = JSON.parse(fs.readFileSync(path.join(d, 'chat/messages.json'), 'utf8'));
  assert.deepEqual(transcript.filter((m) => m.ticket === a.ticket.id).map((m) => m.from), ['user', 'it', 'user', 'it']);
});

test('gateway HTTP: incoming webhook needs the secret', async () => {
  const { d, sd } = desk();
  const gw = createGateway({ env: { WEBHOOK_SECRET: 's3cret', CHAT_PORT: '0' }, sd, dataDir: d, fetchImpl: async () => ({ ok: true }) });
  const srv = gw.listen(0);
  await new Promise((r) => srv.once('listening', r));
  const url = `http://127.0.0.1:${srv.address().port}/webhook/inbound`;
  const body = JSON.stringify({ from: 'lee@contoso.com', text: 'Teams has no sound' });
  assert.equal((await fetch(url, { method: 'POST', body })).status, 401);
  const ok = await fetch(url, { method: 'POST', body, headers: { 'x-vit-secret': 's3cret' } });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).created, true);
  const id = 'HD-1001';
  try {
  const list = async () => (await (await fetch(`http://127.0.0.1:${srv.address().port}/api/messages?user=lee@contoso.com`)).json()).length;
  assert.ok((await list()) > 0);
  sd.updateTicket(id, { status: 'closed' });
  assert.equal(await list(), 0, 'closed tickets clear from the chat');
  } finally { srv.close(); srv.closeAllConnections?.(); }
});
