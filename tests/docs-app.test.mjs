import test from 'node:test';
import assert from 'node:assert/strict';
import { createDocs, mdHtml } from '../mcp/docs/docs.mjs';

const ARTICLE = '---\ntitle: Printer offline\ncategory: hardware\n---\n## Quick fix\n1. Remove the printer.\n2. Add it again.\n';
const PARENT = 'https://www.notion.so/Company-Wiki-0123456789abcdef0123456789abcdef';

test('Notion: makes the IT folder and category under the picked page, then the article; never writes elsewhere', async () => {
  const pages = { '0123456789abcdef0123456789abcdef': { kids: [] } }; let n = 0; const calls = [];
  const fetchImpl = async (url, o = {}) => {
    const u = new URL(url), body = o.body ? JSON.parse(o.body) : null; calls.push([o.method || 'GET', u.pathname, body]);
    const json = (j, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(j) });
    let m;
    if ((m = u.pathname.match(/^\/v1\/blocks\/(\w+)\/children$/))) return json({ results: pages[m[1]].kids.map((k) => ({ id: k, type: 'child_page', child_page: { title: pages[k].title } })), has_more: false });
    if (u.pathname === '/v1/pages' && o.method === 'POST') {
      const id = `${String(++n).padStart(32, 'a')}`, parent = body.parent.page_id.replace(/-/g, '');
      pages[id] = { title: body.properties.title.title[0].text.content, kids: [] }; pages[parent].kids.push(id);
      return json({ id, url: `https://notion.so/${id}` });
    }
    return json({ message: 'unexpected' }, 400);
  };
  const docs = createDocs({ env: { DOCS_APP: 'notion', DOCS_NOTION_TOKEN: 'ntn_x', DOCS_PARENT: PARENT, DOCS_IT_FOLDER: 'IT/Infrastructure' }, fetchImpl });
  const r = await docs.publish({ title: 'Printer offline', markdown: ARTICLE, category: 'hardware' });
  assert.equal(r.folder, 'IT/Infrastructure/Hardware');
  assert.deepEqual(Object.values(pages).map((p) => p.title).filter(Boolean), ['IT', 'Infrastructure', 'Hardware', 'Printer offline']);
  const writes = calls.filter(([m]) => m === 'POST');
  assert.equal(writes[0][2].parent.page_id, '0123456789abcdef0123456789abcdef', 'the first page goes under the picked parent');
  assert.equal(writes.at(-1)[2].children[0].type, 'heading_2');
  await docs.publish({ title: 'Printer offline 2', markdown: ARTICLE, category: 'hardware' });
  assert.equal(calls.filter(([m]) => m === 'POST').length, 5, 'the folders are found, not made twice');
});

test('no docs app, missing keys, and secrets are refused', async () => {
  assert.equal((await createDocs({ env: {} }).status()).ok, false);
  await assert.rejects(createDocs({ env: { DOCS_APP: 'confluence' } }).search('x'), /DOCS_ATLASSIAN_TOKEN/);
  await assert.rejects(createDocs({ env: { DOCS_APP: 'notion', DOCS_NOTION_TOKEN: 'ntn_x' } }).publish({ title: 't', markdown: 'password: hunter2' }), /password/);
  assert.equal(mdHtml(ARTICLE), '<h2>Quick fix</h2><ol><li>Remove the printer.</li><li>Add it again.</li></ol>');
});
