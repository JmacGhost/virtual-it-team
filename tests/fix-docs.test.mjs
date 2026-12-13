import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createDocPublisher } from '../mcp/servicedesk/doc-publish.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARTICLE = '---\ntitle: Printer shows offline on Mac\ncategory: hardware\ntags: [printer]\nupdated: 2026-12-02\n---\n## Quick fix\n1. Remove and re-add the printer.\n';

test('publisher posts to the docs URL, emails, and returns the link the URL gives back', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-docs-'));
  const posted = [], mailed = [];
  const fetchImpl = async (url, o) => { posted.push({ url, body: JSON.parse(o.body), auth: o.headers.authorization }); return { ok: true, json: async () => ({ url: 'https://wiki.example/kb/123' }) }; };
  const docs = createDocPublisher({ env: { DOCS_PUBLISH_URL: 'https://hooks.example/kb', DOCS_PUBLISH_TOKEN: 't0k', DOCS_PUBLISH_EMAIL: 'docs@example.com, kb@example.com' }, dataDir: d, kbDir: d, fetchImpl, sendEmail: async (m) => { mailed.push(m); return { mode: 'simulated' }; } });
  const r = await docs.publish({ file: 'printer-shows-offline-on-mac.md', markdown: ARTICLE, ticketId: 'HD-1' });
  assert.equal(r.link, 'https://wiki.example/kb/123');
  assert.equal(posted[0].body.title, 'Printer shows offline on Mac');
  assert.equal(posted[0].auth, 'Bearer t0k');
  assert.deepEqual(mailed.map((m) => m.to), ['docs@example.com', 'kb@example.com']);
  assert.equal(mailed[0].vars.link, 'https://wiki.example/kb/123');
  assert.equal(docs.linkFor('printer-shows-offline-on-mac.md'), 'https://wiki.example/kb/123');
});

test('with no destination the doc stays local, and a failing URL is reported, not fatal', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-docs-'));
  const local = createDocPublisher({ env: { DOCS_LINK_BASE: 'https://sharepoint.example/it-kb/' }, dataDir: d, kbDir: d, sendEmail: async () => {} });
  const r = await local.publish({ file: 'a.md', markdown: ARTICLE });
  assert.equal(r.link, 'https://sharepoint.example/it-kb/a.md');
  assert.match(r.note, /No docs destination/);
  const bad = createDocPublisher({ env: { DOCS_PUBLISH_URL: 'https://down.example' }, dataDir: d, kbDir: d, fetchImpl: async () => ({ ok: false, status: 502 }), sendEmail: async () => {} });
  const r2 = await bad.publish({ file: 'b.md', markdown: ARTICLE });
  assert.match(r2.problems[0], /502/);
});

test('a ticket can only be resolved once its fix is documented', async (t) => {
  let Client, StdioClientTransport;
  try {
    ({ Client } = await import('@modelcontextprotocol/sdk/client/index.js'));
    ({ StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js'));
  } catch { return t.skip('MCP SDK not installed (npm install)'); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-fixdoc-'));
  const kbDir = path.join(dir, 'kb'); fs.mkdirSync(kbDir);
  fs.writeFileSync(path.join(kbDir, 'forgot-password.md'), '---\ntitle: I forgot my password\n---\nsteps');
  const sd = createLocalBackend({ dataDir: dir, kbDir });
  const a = sd.createTicket({ summary: 'Printer offline on my Mac', requester: 'maya@contoso.com' });
  const b = sd.createTicket({ summary: 'Forgot my password', requester: 'sam@contoso.com' });
  const c = sd.createTicket({ summary: 'Printer offline (again)', requester: 'maya@contoso.com' });
  const client = new Client({ name: 'test', version: '1.0.0' });
  const env = { ...process.env, SERVICEDESK_DATA_DIR: dir, SERVICEDESK_KB_DIR: kbDir, OFFICE_URL: 'http://127.0.0.1:9', DOCS_PUBLISH_EMAIL: 'docs@contoso.com', DOCS_PUBLISH_URL: '', M365_MODE: 'mock', VIT_IDENTITY_PROVIDER: 'microsoft' };
  await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(root, 'mcp/servicedesk/server.mjs')], env, cwd: dir }));
  try {
    const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); return { error: !!r.isError, data: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) }; };
    const r0 = await call('servicedesk_update_ticket', { id: a.id, status: 'resolved' });
    assert.ok(r0.error && /no fix documentation/.test(r0.data));

    const nw = await call('servicedesk_document_fix', { ticket_id: a.id, file_name: 'printer-shows-offline-on-mac', markdown: ARTICLE });
    assert.equal(nw.data.known_fix, false);
    assert.match(nw.data.for_the_person, /no web address/);
    const named = await call('servicedesk_add_comment', { id: a.id, visibility: 'public', body: 'Written up in kb/printer-shows-offline-on-mac.md' });
    assert.ok(named.error && /can't open/.test(named.data), 'a file name never reaches the person');
    assert.equal((await call('servicedesk_add_comment', { id: c.id, visibility: 'internal', body: 'See kb/printer-shows-offline-on-mac.md' })).error, false, 'IT can still use it');
    assert.ok(fs.existsSync(path.join(kbDir, 'printer-shows-offline-on-mac.md')));
    assert.match(nw.data.sent_to[0], /docs@contoso.com/);
    assert.ok(fs.readdirSync(path.join(dir, 'outbox')).some((f) => f.includes('kb-article')));
    assert.match(sd.getTicket(a.id).comments.at(-1).body, /New fix documented: Printer shows offline on Mac\. Documentation: kb\/printer-shows-offline-on-mac\.md/);
    assert.equal((await call('servicedesk_update_ticket', { id: a.id, status: 'resolved' })).error, false);

    // a recurring fix links the existing article
    const kn = await call('servicedesk_document_fix', { ticket_id: b.id, file_name: 'forgot-password' });
    assert.equal(kn.data.known_fix, true);
    assert.match(sd.getTicket(b.id).comments.at(-1).body, /Known fix: I forgot my password/);
    const again = await call('servicedesk_document_fix', { ticket_id: c.id, file_name: 'printer-shows-offline-on-mac' });
    assert.equal(again.data.known_fix, true);
    assert.equal((await call('servicedesk_document_fix', { ticket_id: c.id, file_name: 'no-such-article' })).error, true);
    assert.equal((await call('servicedesk_document_fix', { ticket_id: c.id, file_name: 'x', markdown: '---\ntitle: x\n---\npassword: hunter2' })).error, true);

    // nothing to fix: allowed with a reason, recorded on the ticket
    const d = sd.createTicket({ summary: 'dup', requester: 'x@contoso.com' });
    assert.equal((await call('servicedesk_update_ticket', { id: d.id, status: 'closed', no_doc_reason: 'Duplicate of ' + a.id })).error, false);
    assert.match(sd.getTicket(d.id).comments.at(-1).body, /without fix documentation: Duplicate/);
  } finally { await client.close(); }
});

test('people get a link that opens or no link at all, never a file name', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-docs-'));
  fs.writeFileSync(path.join(d, 'a.md'), ARTICLE);
  fs.writeFileSync(path.join(d, 'kb-links.json'), JSON.stringify({ 'a.md': { link: 'kb/a.md' } }));
  const make = (env) => createDocPublisher({ env, dataDir: d, kbDir: d, sendEmail: async () => {} });
  const none = make({}), web = make({ DOCS_LINK_BASE: 'https://sp.example/kb' });
  for (const x of ['See kb/a.md.', 'See `a.md`', 'See /app/kb/a.md', '[steps](kb/a.md)', 'kb/not-there.md']) assert.throws(() => none.publicText(x), /can't open/, x);
  for (const x of ['Open README.md', 'https://sp.example/kb/a.md', 'Restart Teams.', 'Read https://x.example/kb/a.md.']) assert.equal(none.publicText(x), x);
  assert.equal(web.publicText('See kb/a.md. [steps](kb/a.md)'), 'See https://sp.example/kb/a.md. [steps](https://sp.example/kb/a.md)');
  assert.match(none.forPerson(none.linkFor('a.md')), /no web address/);
  assert.match(web.forPerson(web.linkFor('a.md')), /https:\/\/sp\.example\/kb\/a\.md/);
});

test('docs app: the IT folder senior IT picked decides where pages go, and a Notion/Confluence page link becomes the ticket link', async () => {
  const { docsDestination, docsConfig } = await import('../mcp/servicedesk/doc-publish.mjs');
  const cfg = docsConfig({ DOCS_APP: 'confluence', DOCS_PARENT: 'IT', DOCS_IT_FOLDER: '/IT/Infrastructure/' });
  assert.deepEqual(docsDestination(cfg, 'network-wifi'), { app: 'confluence', parent: 'IT', folder: 'IT/Infrastructure', path: 'IT/Infrastructure/Network Wifi', mcp_server: 'confluence', search_with: 'confluence' });
  assert.equal(docsDestination(docsConfig({ DOCS_APP: 'notion', DOCS_FOLDER_LAYOUT: 'flat' }), 'hardware').path, 'IT Documentation');
  assert.equal(docsDestination(docsConfig({ DOCS_APP: 'sharepoint' })).mcp_server, null, 'SharePoint is searched, not written');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-docs-'));
  const posted = [];
  const docs = createDocPublisher({ env: { DOCS_APP: 'notion', DOCS_PUBLISH_URL: 'https://hooks.example/kb' }, dataDir: d, kbDir: d, fetchImpl: async (u, o) => { posted.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ url: 'https://other' }) }; }, sendEmail: async () => {} });
  const r = await docs.publish({ file: 'a.md', markdown: ARTICLE, publishedUrl: 'https://notion.so/page-1' });
  assert.equal(r.link, 'https://notion.so/page-1');
  assert.equal(posted[0].folder, 'IT Documentation/Hardware');
  assert.match((await docs.publish({ file: 'b.md', markdown: ARTICLE })).problems[0], /no published_url/);
});
