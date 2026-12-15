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

test('Confluence: a token with scopes goes through the gateway; the page is made once and updated after', async () => {
  const { markdownToStorage } = await import('../mcp/servicedesk/confluence-docs.mjs');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-docs-'));
  const calls = [];
  let pages = [];
  const reply = (status, body) => ({ ok: status < 400, status, text: async () => (body ? JSON.stringify(body) : ''), json: async () => body });
  const fetchImpl = async (url, o = {}) => {
    calls.push({ url, method: o.method || 'GET', body: o.body ? JSON.parse(o.body) : null, auth: o.headers?.authorization });
    if (url.startsWith('https://acme.atlassian.net/wiki/')) return reply(401, { message: 'Unauthorized; scope does not match' });
    if (url === 'https://acme.atlassian.net/_edge/tenant_info') return reply(200, { cloudId: 'c-123' });
    const gw = 'https://api.atlassian.com/ex/confluence/c-123/wiki';
    if (url === `${gw}/api/v2/spaces?keys=IT&limit=1`) return reply(200, { results: [{ id: '77', key: 'IT' }] });
    if (url.startsWith(`${gw}/api/v2/pages?space-id=77&title=`)) return reply(200, { results: pages });
    if (url === `${gw}/api/v2/pages` && o.method === 'POST') { pages = [{ id: '900', version: { number: 1 } }]; return reply(200, { id: '900', _links: { webui: '/spaces/IT/pages/900/Printer' } }); }
    if (url === `${gw}/api/v2/pages/900` && o.method === 'PUT') return reply(200, { id: '900', _links: { webui: '/spaces/IT/pages/900/Printer' } });
    return reply(404, { message: `unexpected ${url}` });
  };
  const env = { DOCS_CONFLUENCE_SPACE: 'IT', ATLASSIAN_SITE: 'https://acme.atlassian.net/', ATLASSIAN_EMAIL: 'it@acme.example', DOCS_CONFLUENCE_TOKEN: 'scoped' };
  const docs = createDocPublisher({ env, dataDir: d, kbDir: d, fetchImpl, sendEmail: async () => {} });
  const r = await docs.publish({ file: 'printer-shows-offline-on-mac.md', markdown: ARTICLE, ticketId: 'HD-7' });
  assert.deepEqual(r.problems, []);
  assert.equal(r.link, 'https://acme.atlassian.net/wiki/spaces/IT/pages/900/Printer');
  assert.match(r.sent_to[0], /Confluence \(IT, new page\)/);
  const made = calls.find((c) => c.method === 'POST');
  assert.equal(made.body.title, 'Printer shows offline on Mac');
  assert.equal(made.body.spaceId, '77');
  assert.match(made.body.body.value, /<h2>Quick fix<\/h2>\n<ol><li>Remove and re-add the printer.<\/li><\/ol>/);
  assert.match(made.body.body.value, /from ticket HD-7/);
  assert.equal(made.auth, 'Basic ' + Buffer.from('it@acme.example:scoped').toString('base64'));
  assert.equal(docs.linkFor('printer-shows-offline-on-mac.md'), r.link);
  // the same article again: the page is updated (version 2), not made twice
  const r2 = await docs.publish({ file: 'printer-shows-offline-on-mac.md', markdown: ARTICLE, ticketId: 'HD-8' });
  const upd = calls.find((c) => c.method === 'PUT');
  assert.equal(upd.body.version.number, 2);
  assert.match(r2.sent_to[0], /page updated/);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 1);
  // markdown to storage: escaping, code, bold, links, and lists that switch kind
  const html = markdownToStorage('---\ntitle: x\n---\n# A & B\nUse **Resume** and `lpstat -p`.\n- one\n1. two\n\n[Docs](https://example.com/a)');
  assert.match(html, /<h1>A &amp; B<\/h1>/);
  assert.match(html, /<strong>Resume<\/strong> and <code>lpstat -p<\/code>/);
  assert.match(html, /<ul><li>one<\/li><\/ul>\n<ol><li>two<\/li><\/ol>/);
  assert.match(html, /<a href="https:\/\/example.com\/a">Docs<\/a>/);
});

test('Confluence: a refused token is reported with the scopes it needs, and nothing breaks', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-docs-'));
  const reply = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body });
  const fetchImpl = async (url) => (url.endsWith('/_edge/tenant_info') ? reply(200, { cloudId: 'c-1' }) : reply(401, { message: 'no' }));
  const docs = createDocPublisher({ env: { DOCS_CONFLUENCE_SPACE: 'IT', ATLASSIAN_SITE: 'acme.atlassian.net', ATLASSIAN_EMAIL: 'a@b.c', ATLASSIAN_API_TOKEN: 'x' }, dataDir: d, kbDir: d, fetchImpl, sendEmail: async () => {} });
  const r = await docs.publish({ file: 'a.md', markdown: ARTICLE });
  assert.match(r.problems[0], /Confluence .* 401\. .*write:page:confluence/);
  assert.equal(r.link, 'kb/a.md');
  assert.equal(r.note, undefined);
  const none = createDocPublisher({ env: { DOCS_CONFLUENCE_SPACE: 'IT' }, dataDir: d, kbDir: d, fetchImpl, sendEmail: async () => {} });
  assert.match((await none.publish({ file: 'b.md', markdown: ARTICLE })).problems[0], /needs ATLASSIAN_SITE/);
});

test('a quoted title in the front matter is published without its quotes', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-docs-'));
  const posted = [];
  const fetchImpl = async (url, o) => { posted.push(JSON.parse(o.body)); return { ok: true, json: async () => ({}) }; };
  const docs = createDocPublisher({ env: { DOCS_PUBLISH_URL: 'https://hooks.example/kb' }, dataDir: d, kbDir: d, fetchImpl, sendEmail: async () => {} });
  const r = await docs.publish({ file: 'group-acme-dept-x.md', markdown: '---\ntitle: "Group: acme-dept-x"\n---\nbody\n' });
  assert.equal(r.title, 'Group: acme-dept-x');
  assert.equal(posted[0].title, 'Group: acme-dept-x');
});

test('Confluence: markdown tables become real tables, with the first row as the header', async () => {
  const { markdownToStorage } = await import('../mcp/servicedesk/confluence-docs.mjs');
  const html = markdownToStorage('Patterns:\n\n| What | Pattern |\n|---|---|\n| App | `<co>-<app>` |\n| Dept group | acme-dept-finance |\nAfter.');
  assert.match(html, /<p>Patterns:<\/p>\n<table><tbody><tr><th>What<\/th><th>Pattern<\/th><\/tr><tr><td>App<\/td><td><code>&lt;co&gt;-&lt;app&gt;<\/code><\/td><\/tr><tr><td>Dept group<\/td><td>acme-dept-finance<\/td><\/tr><\/tbody><\/table>\n<p>After.<\/p>/);
  assert.doesNotMatch(html, /\|---/);
});
