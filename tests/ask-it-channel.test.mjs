import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createGateway } from '../chat/gateway.mjs';

function desk() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-askit-'));
  return { d, sd: createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') }) };
}

test('Slack Ask IT channel: each new post is a ticket, its thread is the conversation, IT staff notes stay internal', async () => {
  const { d, sd } = desk();
  const slackCalls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body || '{}');
    slackCalls.push([url.split('/').pop(), body]);
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const woken = [];
  const env = { SLACK_BOT_TOKEN: 'xoxb-test', ASK_IT_SLACK_CHANNELS: 'C_ASKIT', ASK_IT_STAFF: 'it.lead@contoso.com' };
  const gw = createGateway({ env, sd, dataDir: d, fetchImpl, onMessage: (id) => woken.push(id) });

  const a = await gw.slackMessage({ from: 'sam@contoso.com', text: 'Teams keeps crashing', channel: 'C_ASKIT', channel_type: 'channel', thread: null, ts: '100.1' });
  const b = await gw.slackMessage({ from: 'sam@contoso.com', text: 'Also my printer is offline', channel: 'C_ASKIT', channel_type: 'channel', thread: null, ts: '200.1' });
  assert.equal(a.created, true);
  assert.equal(b.created, true);
  assert.notEqual(a.ticket.id, b.ticket.id, 'two posts from the same person are two tickets');
  const ack = slackCalls.find(([m, body]) => m === 'chat.postMessage' && body.thread_ts === '100.1');
  assert.match(ack[1].text, new RegExp(`logged this as ${a.ticket.id}`));
  assert.equal(ack[1].channel, 'C_ASKIT');

  // a colleague and the requester reply in the first post's thread
  const r1 = await gw.slackMessage({ from: 'pat@contoso.com', text: 'Same for me', channel: 'C_ASKIT', channel_type: 'channel', thread: '100.1', ts: '100.2' });
  const r2 = await gw.slackMessage({ from: 'sam@contoso.com', text: 'It crashes on startup', channel: 'C_ASKIT', channel_type: 'channel', thread: '100.1', ts: '100.3' });
  assert.equal(r1.ticket.id, a.ticket.id);
  assert.equal(r2.ticket.id, a.ticket.id);
  // IT staff: no ticket for their own posts, thread replies are internal notes
  assert.equal(await gw.slackMessage({ from: 'it.lead@contoso.com', text: 'Heads up: Wi-Fi maintenance tonight', channel: 'C_ASKIT', channel_type: 'channel', thread: null, ts: '300.1' }), null);
  await gw.slackMessage({ from: 'it.lead@contoso.com', text: 'Known Teams bug, patch coming', channel: 'C_ASKIT', channel_type: 'channel', thread: '100.1', ts: '100.4' });
  const t = sd.getTicket(a.ticket.id);
  assert.deepEqual(t.comments.map((c) => [c.visibility, c.body.slice(0, 12)]), [['public', 'Same for me'], ['public', 'It crashes o'], ['internal', 'slack thread']]);
  // chit-chat threads and other channels are ignored
  assert.equal(await gw.slackMessage({ from: 'sam@contoso.com', text: 'lol', channel: 'C_ASKIT', channel_type: 'channel', thread: '999.1', ts: '999.2' }), null);
  assert.equal(await gw.slackMessage({ from: 'sam@contoso.com', text: 'lunch?', channel: 'C_RANDOM', channel_type: 'channel', thread: null, ts: '400.1' }), null);
  // DMs still work
  assert.equal((await gw.slackMessage({ from: 'sam@contoso.com', text: 'new: VPN down', channel: 'D1', channel_type: 'im', ts: '500.1' })).created, true);
  // the team's reply goes back into the thread
  await new Promise((r) => setTimeout(r, 5));
  sd.addComment(a.ticket.id, { body: 'Hi Sam, please update Teams to the latest version.', visibility: 'public', author: 'help-desk-tech' });
  slackCalls.length = 0;
  await gw.deliverReplies();
  const reply = slackCalls.find(([m]) => m === 'chat.postMessage');
  assert.equal(reply[1].thread_ts, '100.1');
  assert.match(reply[1].text, /update Teams/);
  assert.equal(sd.search({ limit: 50 }).length, 3);
});

test('Teams Ask IT channel: a Workflow post opens a ticket, Graph reads thread replies, answers go back to the thread', async () => {
  const { d, sd } = desk();
  const flowPosts = [];
  let replies = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    if (u.host === 'login.microsoftonline.com') return { ok: true, json: async () => ({ access_token: 'tok', expires_in: 3600 }) };
    if (u.host === 'graph.microsoft.com' && u.pathname.includes('/replies')) return { ok: true, json: async () => ({ value: replies }) };
    if (u.host === 'graph.microsoft.com' && u.pathname.startsWith('/v1.0/users/')) {
      const id = u.pathname.split('/').pop();
      return { ok: true, json: async () => ({ mail: { 'u-maya': 'maya@contoso.com', 'u-lead': 'it.lead@contoso.com' }[id] }) };
    }
    flowPosts.push(JSON.parse(init.body));
    return { ok: true, status: 200 };
  };
  const env = { TEAMS_REPLY_WEBHOOK: 'https://prod-9.westeurope.logic.azure.com/workflows/reply', ASK_IT_STAFF: 'it.lead@contoso.com', AZURE_TENANT_ID: 't', AZURE_CLIENT_ID: 'c', AZURE_CLIENT_SECRET: 's' };
  const gw = createGateway({ env, sd, dataDir: d, fetchImpl });

  // what the Teams Workflow sends for a new channel post (Teams gives HTML)
  const a = await gw.channelPost({ from: 'maya@contoso.com', text: '<p>Can&#39;t open the Finance SharePoint site</p>', source: 'teams', team: 'T1', channel: '19:askit', thread: null, ts: '1700000000001' });
  assert.equal(a.created, true);
  assert.equal(a.ticket.summary, "Can't open the Finance SharePoint site");
  assert.deepEqual([flowPosts[0].team, flowPosts[0].channel, flowPosts[0].thread], ['T1', '19:askit', '1700000000001']);
  assert.match(flowPosts[0].text, /logged this as/);

  const later = (s) => new Date(Date.now() + s * 1000).toISOString();
  replies = [
    { id: 'r1', messageType: 'message', createdDateTime: later(1), from: { application: { displayName: 'Workflows' } }, body: { content: flowPosts[0].text } },
    { id: 'r2', messageType: 'message', createdDateTime: later(2), from: { user: { id: 'u-maya' } }, body: { content: '<p>It says access denied</p>' } },
    { id: 'r3', messageType: 'message', createdDateTime: later(3), from: { user: { id: 'u-lead' } }, body: { content: 'She is not in Finance-Readers' } },
  ];
  assert.equal(await gw.pollTeamsReplies(), 2);
  assert.equal(await gw.pollTeamsReplies(), 0, 'each reply is read once');
  const t = sd.getTicket(a.ticket.id);
  assert.deepEqual(t.comments.map((c) => [c.visibility, c.body]), [['public', 'It says access denied'], ['internal', 'teams thread note from it.lead@contoso.com: She is not in Finance-Readers']]);

  flowPosts.length = 0;
  await new Promise((r) => setTimeout(r, 5));
  sd.addComment(a.ticket.id, { body: 'Hi Maya, I have asked your manager to approve access.', visibility: 'public', author: 'help-desk-access-manager' });
  await gw.deliverReplies();
  assert.equal(flowPosts[0].thread, '1700000000001');
  assert.match(flowPosts[0].text, /approve access/);
});

test('Teams Workflow posts reach the incoming webhook with ask_it', async () => {
  const { d, sd } = desk();
  const gw = createGateway({ env: { WEBHOOK_SECRET: 's3cret', CHAT_PORT: '0' }, sd, dataDir: d, fetchImpl: async () => ({ ok: true }) });
  const srv = gw.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const port = srv.address().port;
  const post = (body) => fetch(`http://127.0.0.1:${port}/webhook/inbound`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-vit-secret': 's3cret', 'x-forwarded-for': '1.2.3.4' }, body: JSON.stringify(body) }).then((r) => r.json());
  try {
    const a = await post({ ask_it: true, source: 'teams', from: 'maya@contoso.com', text: 'Laptop is slow', team: 'T1', channel: '19:askit', message_id: 'm1' });
    const b = await post({ ask_it: true, source: 'teams', from: 'maya@contoso.com', text: 'Mouse broken', team: 'T1', channel: '19:askit', message_id: 'm2' });
    assert.equal(a.created, true);
    assert.equal(b.created, true);
    assert.notEqual(a.ticket_id, b.ticket_id);
    assert.equal(sd.getTicket(a.ticket_id).meta.chat.thread, 'm1');
  } finally { srv.close(); }
});
