// IT documentation in the company's docs app: Notion, Confluence, Google Drive or SharePoint.
// The agents search past fixes there and write each new fix into the IT folder senior IT picked
// (DOCS_APP, DOCS_PARENT, DOCS_IT_FOLDER, DOCS_FOLDER_LAYOUT). Every write goes inside that folder:
// the agent only gives a title, the article and its category, never where it goes.
// Keys (Settings > Keys, or the setup wizard's Documentation step):
//   Notion       DOCS_NOTION_TOKEN (an internal integration secret; share the parent page with it)
//   Confluence   ATLASSIAN_SITE, DOCS_ATLASSIAN_EMAIL (or ATLASSIAN_EMAIL), DOCS_ATLASSIAN_TOKEN (an API token)
//   Google Drive DOCS_GOOGLE_SA_FILE (a service account JSON key; add it to the shared drive as Content manager)
//   SharePoint   DOCS_MS_TENANT_ID, DOCS_MS_CLIENT_ID, DOCS_MS_CLIENT_SECRET (or the MS_* ones), an Entra app with
//                Sites.Selected (write on that one site) or Sites.ReadWrite.All
import fs from 'node:fs';
import crypto from 'node:crypto';
import { docsConfig } from '../servicedesk/doc-publish.mjs';

const enc = encodeURIComponent;
const stripFront = (md) => String(md || '').replace(/^---\n[\s\S]*?\n---\n?/, '').trim();
const titleCase = (s) => String(s).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

// Markdown -> simple lines: {kind: h1|h2|h3|li|ol|code|p, text}
export function mdLines(md) {
  const out = []; let code = null;
  for (const raw of stripFront(md).split('\n')) {
    if (/^```/.test(raw)) { if (code) { out.push({ kind: 'code', text: code.join('\n') }); code = null; } else code = []; continue; }
    if (code) { code.push(raw); continue; }
    const l = raw.trimEnd(); if (!l.trim()) continue;
    let m;
    if ((m = l.match(/^(#{1,3})\s+(.*)/))) out.push({ kind: `h${m[1].length}`, text: m[2] });
    else if ((m = l.match(/^\s*[-*]\s+(.*)/))) out.push({ kind: 'li', text: m[1] });
    else if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))) out.push({ kind: 'ol', text: m[1] });
    else out.push({ kind: 'p', text: l.trim() });
  }
  if (code) out.push({ kind: 'code', text: code.join('\n') });
  return out;
}
export function mdHtml(md) {
  let html = '', list = null;
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const { kind, text } of mdLines(md)) {
    const want = kind === 'li' ? 'ul' : kind === 'ol' ? 'ol' : null;
    if (want !== list) { close(); if (want) { html += `<${want}>`; list = want; } }
    if (want) html += `<li>${inline(text)}</li>`;
    else if (kind === 'code') html += `<pre>${esc(text)}</pre>`;
    else html += `<${kind}>${inline(text)}</${kind}>`;
  }
  close();
  return html;
}

export function createDocs({ env = process.env, fetchImpl = fetch } = {}) {
  const cfg = docsConfig(env);
  const levels = (category) => [...cfg.folder.split('/').filter(Boolean), ...(cfg.layout === 'by-category' && category ? [titleCase(category)] : [])];
  async function http(url, opts = {}, what = 'The docs app') {
    const r = await fetchImpl(url, { ...opts, signal: AbortSignal.timeout(20000) });
    const text = await r.text();
    let j; try { j = text ? JSON.parse(text) : {}; } catch { j = { text }; }
    if (!r.ok) {
      const msg = j.message || j.error?.message || j.error_description || (typeof j.error === 'string' ? j.error : '') || j.errorMessages?.[0] || text.slice(0, 160);
      const e = new Error(`${what} answered ${r.status}${msg ? `: ${String(msg).slice(0, 200)}` : ''}`); e.status = r.status; throw e;
    }
    return j;
  }

  // ---- Notion
  function notion() {
    const token = env.DOCS_NOTION_TOKEN || '';
    const h = { authorization: `Bearer ${token}`, 'notion-version': '2022-06-28', 'content-type': 'application/json' };
    const api = (p, o = {}) => http(`https://api.notion.com/v1${p}`, { ...o, headers: h }, 'Notion');
    const idOf = (s) => (String(s).replace(/-/g, '').match(/[0-9a-f]{32}(?=[^0-9a-f]*$)/i) || [])[0] || '';
    const plain = (rt) => (rt || []).map((t) => t.plain_text || t.text?.content || '').join('');
    const children = async (id) => { const out = []; let c; do { const j = await api(`/blocks/${id}/children?page_size=100${c ? `&start_cursor=${c}` : ''}`); out.push(...j.results); c = j.has_more ? j.next_cursor : null; } while (c); return out; };
    const childPage = async (parent, title) => (await children(parent)).find((b) => b.type === 'child_page' && b.child_page.title.trim().toLowerCase() === title.toLowerCase());
    const rich = (text) => [{ type: 'text', text: { content: String(text).slice(0, 1900) } }];
    const blocks = (md) => mdLines(md).map(({ kind, text }) => {
      const type = { h1: 'heading_1', h2: 'heading_2', h3: 'heading_3', li: 'bulleted_list_item', ol: 'numbered_list_item', code: 'code', p: 'paragraph' }[kind];
      return { object: 'block', type, [type]: { rich_text: rich(text.replace(/\*\*|`/g, '')), ...(type === 'code' ? { language: 'plain text' } : {}) } };
    }).slice(0, 100);
    const makePage = (parent, title, md) => api('/pages', { method: 'POST', body: JSON.stringify({ parent: { page_id: parent }, properties: { title: { title: rich(title) } }, ...(md ? { children: blocks(md) } : {}) }) });
    async function folderId(category, create) {
      let at = idOf(cfg.parent);
      for (const name of levels(category)) { const f = await childPage(at, name); if (f) at = f.id; else if (create) at = (await makePage(at, name)).id; else return null; }
      return at;
    }
    return {
      missing: [!token && 'DOCS_NOTION_TOKEN'].filter(Boolean),
      async check() {
        if (!idOf(cfg.parent)) return { ok: false, detail: 'Pick the Notion page the IT folder goes under (or paste its link).' };
        const p = await api(`/pages/${idOf(cfg.parent)}`).catch((e) => { throw new Error(e.status === 404 ? 'Notion can\'t see that page. Open it in Notion, click ••• > Connections, and add your integration.' : e.message); });
        const f = await folderId(null, false);
        return { ok: true, detail: `Connected to Notion. The team can see "${plain(p.properties?.title?.title) || 'the parent page'}"${f ? ` and its ${cfg.folder} folder` : `; it makes the ${cfg.folder} folder there with the first fix`}.` };
      },
      async places() { const j = await api('/search', { method: 'POST', body: JSON.stringify({ filter: { property: 'object', value: 'page' }, page_size: 50 }) }); return j.results.map((p) => ({ value: p.url, label: plain(Object.values(p.properties || {}).find((x) => x.type === 'title')?.title) || 'Untitled' })); },
      async allowed() { const root = await folderId(null, false); if (!root) return []; return [root, ...(await children(root)).filter((b) => b.type === 'child_page').map((b) => b.id)].map((x) => x.replace(/-/g, '')); },
      async search(q) {
        const ok = new Set(await this.allowed()); if (!ok.size) return [];
        const j = await api('/search', { method: 'POST', body: JSON.stringify({ query: q, filter: { property: 'object', value: 'page' }, page_size: 50 }) });
        return j.results.filter((p) => ok.has(String(p.parent?.page_id || '').replace(/-/g, '')))
          .map((p) => ({ id: p.id, title: plain(Object.values(p.properties || {}).find((x) => x.type === 'title')?.title), url: p.url }));
      },
      async read(id) {
        const p = await api(`/pages/${idOf(id) || id}`);
        if (!(await this.allowed()).includes(String(p.parent?.page_id || '').replace(/-/g, ''))) throw new Error('That page isn\'t in the IT folder.');
        return { title: plain(Object.values(p.properties || {}).find((x) => x.type === 'title')?.title), url: p.url, text: (await children(p.id)).map((b) => plain(b[b.type]?.rich_text)).filter(Boolean).join('\n') };
      },
      async publish({ title, markdown, category }) {
        const folder = await folderId(category, true);
        const old = await childPage(folder, title);
        if (!old) { const p = await makePage(folder, title, markdown); return { url: p.url, created: true }; }
        for (const b of await children(old.id)) if (b.type !== 'child_page') await api(`/blocks/${b.id}`, { method: 'DELETE' });
        await api(`/blocks/${old.id}/children`, { method: 'PATCH', body: JSON.stringify({ children: blocks(markdown) }) });
        return { url: (await api(`/pages/${old.id}`)).url, created: false };
      },
    };
  }

  // ---- Confluence (Cloud REST, API token)
  function confluence() {
    const site = String(env.ATLASSIAN_SITE || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    const email = env.DOCS_ATLASSIAN_EMAIL || env.ATLASSIAN_EMAIL || '', token = env.DOCS_ATLASSIAN_TOKEN || '';
    const base = `https://${site}/wiki`;
    const h = { authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`, accept: 'application/json', 'content-type': 'application/json' };
    const api = (p, o = {}) => http(`${base}${p}`, { ...o, headers: h }, 'Confluence');
    const link = (pg) => `${base}${pg._links?.webui || ''}`;
    let rootP = null;
    const root = () => (rootP ||= (async () => {
      const m = String(cfg.parent).match(/\/pages\/(\d+)/);
      if (m) { const pg = await api(`/api/v2/pages/${m[1]}`); return { spaceId: pg.spaceId, parentId: pg.id }; }
      const key = (String(cfg.parent).match(/\/spaces\/([^/?#]+)/) || [, cfg.parent])[1].trim();
      const s = (await api(`/api/v2/spaces?keys=${enc(key)}`)).results?.[0];
      if (!s) throw new Error(`Confluence has no space "${key}" that this account can see.`);
      return { spaceId: s.id, parentId: s.homepageId };
    })().catch((e) => { rootP = null; throw e; }));
    const findChild = async (spaceId, parentId, title) => ((await api(`/api/v2/pages?space-id=${spaceId}&title=${enc(title)}&limit=25`)).results || []).find((p) => String(p.parentId) === String(parentId));
    const create = (spaceId, parentId, title, html) => api('/api/v2/pages', { method: 'POST', body: JSON.stringify({ spaceId, parentId, status: 'current', title, body: { representation: 'storage', value: html || '' } }) });
    async function folderId(category, make) {
      const { spaceId, parentId } = await root(); let at = parentId;
      for (const name of levels(category)) {
        const f = await findChild(spaceId, at, name);
        if (f) at = f.id;
        else if (!make) return null;
        else at = (await create(spaceId, at, name).catch(async (e) => (e.status === 400 ? create(spaceId, at, `${name} (${cfg.folder.split('/').pop()})`) : Promise.reject(e)))).id;
      }
      return at;
    }
    return {
      missing: [!site && 'ATLASSIAN_SITE', !email && 'DOCS_ATLASSIAN_EMAIL', !token && 'DOCS_ATLASSIAN_TOKEN'].filter(Boolean),
      async check() {
        if (!cfg.parent) return { ok: false, detail: 'Pick the Confluence space (or page) the IT folder goes under.' };
        const f = await folderId(null, false);
        return { ok: true, detail: `Connected to Confluence at ${site}. The team can see that space${f ? ` and its ${cfg.folder} page` : `; it makes the ${cfg.folder} page there with the first fix`}.` };
      },
      async places() { return ((await api('/api/v2/spaces?limit=100&status=current')).results || []).map((s) => ({ value: s.key, label: `${s.name} (${s.key})` })); },
      async search(q) {
        const f = await folderId(null, false); if (!f) return [];
        const j = await api(`/rest/api/search?limit=10&cql=${enc(`ancestor=${f} and type=page and text~"${String(q).replace(/["\\]/g, ' ')}"`)}`);
        return (j.results || []).map((r) => ({ id: r.content?.id, title: r.content?.title || r.title, url: `${base}${r.url || r.content?._links?.webui || ''}` }));
      },
      async read(id) {
        const f = await folderId(null, false);
        const anc = (await api(`/api/v2/pages/${id}/ancestors?limit=50`)).results || [];
        if (!f || !anc.some((a) => String(a.id) === String(f))) throw new Error('That page isn\'t in the IT folder.');
        const pg = await api(`/api/v2/pages/${id}?body-format=storage`);
        return { title: pg.title, url: link(pg), text: String(pg.body?.storage?.value || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() };
      },
      async publish({ title, markdown, category }) {
        const { spaceId } = await root(); const folder = await folderId(category, true), html = mdHtml(markdown);
        const old = await findChild(spaceId, folder, title);
        if (!old) return { url: link(await create(spaceId, folder, title, html)), created: true };
        const cur = await api(`/api/v2/pages/${old.id}`);
        const pg = await api(`/api/v2/pages/${old.id}`, { method: 'PUT', body: JSON.stringify({ id: old.id, status: 'current', title, body: { representation: 'storage', value: html }, version: { number: cur.version.number + 1, message: 'Updated by the Virtual IT Team' } }) });
        return { url: link(pg), created: false };
      },
    };
  }

  // ---- Google Drive (service account in a shared drive)
  function drive() {
    let key = null; try { key = JSON.parse(fs.readFileSync(env.DOCS_GOOGLE_SA_FILE, 'utf8')); } catch {}
    let tok = null;
    async function token() {
      if (tok && tok.exp > Date.now() + 60e3) return tok.value;
      const now = Math.floor(Date.now() / 1000), b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: key.client_email, scope: 'https://www.googleapis.com/auth/drive', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
      const jwt = `${unsigned}.${crypto.createSign('RSA-SHA256').update(unsigned).sign(key.private_key).toString('base64url')}`;
      const j = await http('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }) }, 'Google');
      tok = { value: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
      return tok.value;
    }
    const all = 'supportsAllDrives=true&includeItemsFromAllDrives=true';
    const api = async (p, o = {}) => http(`https://www.googleapis.com${p}`, { ...o, headers: { authorization: `Bearer ${await token()}`, ...(o.headers || {}) } }, 'Google Drive');
    const list = (q, fields = 'files(id,name,webViewLink,parents)') => api(`/drive/v3/files?${all}&corpora=allDrives&pageSize=100&fields=${enc(fields)}&q=${enc(q)}`).then((j) => j.files || []);
    const qs = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const FOLDER = 'application/vnd.google-apps.folder';
    const parentId = () => (String(cfg.parent).match(/folders\/([\w-]+)/) || [, String(cfg.parent).trim()])[1];
    const child = async (p, name, folder) => (await list(`'${p}' in parents and name='${qs(name)}' and trashed=false${folder ? ` and mimeType='${FOLDER}'` : ` and mimeType!='${FOLDER}'`}`))[0];
    async function folderId(category, make) {
      let at = parentId();
      for (const name of levels(category)) {
        const f = await child(at, name, true);
        if (f) at = f.id; else if (!make) return null;
        else at = (await api(`/drive/v3/files?supportsAllDrives=true`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, mimeType: FOLDER, parents: [at] }) })).id;
      }
      return at;
    }
    const allowed = async () => { const r = await folderId(null, false); return r ? [r, ...(await list(`'${r}' in parents and mimeType='${FOLDER}' and trashed=false`)).map((f) => f.id)] : []; };
    return {
      missing: [!key?.client_email && 'DOCS_GOOGLE_SA_FILE'].filter(Boolean),
      async check() {
        if (!parentId()) return { ok: false, detail: 'Pick the shared drive folder the IT folder goes in.' };
        const p = await api(`/drive/v3/files/${parentId()}?supportsAllDrives=true&fields=name,driveId,capabilities(canAddChildren)`).catch((e) => { throw new Error(e.status === 404 ? `Google Drive can't see that folder. Add ${key.client_email} to the shared drive as Content manager.` : e.message); });
        if (!p.driveId) return { ok: false, detail: `"${p.name}" is in someone's My Drive. Service accounts can only write in a shared drive: put the IT folder in a shared drive and add ${key.client_email} as Content manager.` };
        if (!p.capabilities?.canAddChildren) return { ok: false, detail: `The team can see "${p.name}" but can't add to it. Make ${key.client_email} a Content manager of the shared drive.` };
        return { ok: true, detail: `Connected to Google Drive. The team can write in "${p.name}"${(await folderId(null, false)) ? ` and its ${cfg.folder} folder` : `; it makes the ${cfg.folder} folder there with the first fix`}.` };
      },
      async places() { return (await list(`mimeType='${FOLDER}' and trashed=false`, 'files(id,name,webViewLink)')).map((f) => ({ value: f.id, label: f.name })); },
      async search(q) { const ids = await allowed(); if (!ids.length) return []; return (await list(`(${ids.map((i) => `'${i}' in parents`).join(' or ')}) and fullText contains '${qs(q)}' and trashed=false and mimeType!='${FOLDER}'`)).map((f) => ({ id: f.id, title: f.name, url: f.webViewLink })); },
      async read(id) {
        const f = await api(`/drive/v3/files/${enc(id)}?supportsAllDrives=true&fields=name,parents,webViewLink`);
        const ok = await allowed();
        if (!(f.parents || []).some((x) => ok.includes(x))) throw new Error('That file isn\'t in the IT folder.');
        const r = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${enc(id)}/export?mimeType=text/plain`, { headers: { authorization: `Bearer ${await token()}` } });
        return { title: f.name, url: f.webViewLink, text: r.ok ? (await r.text()).slice(0, 20000) : '' };
      },
      async publish({ title, markdown, category }) {
        const folder = await folderId(category, true), old = await child(folder, title, false);
        const boundary = 'vit' + crypto.randomBytes(8).toString('hex'), html = `<html><body>${mdHtml(markdown)}</body></html>`;
        const meta = old ? {} : { name: title, mimeType: 'application/vnd.google-apps.document', parents: [folder] };
        const body = `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\ncontent-type: text/html; charset=UTF-8\r\n\r\n${html}\r\n--${boundary}--`;
        const f = await api(`/upload/drive/v3/files${old ? `/${old.id}` : ''}?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink`, { method: old ? 'PATCH' : 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body });
        return { url: f.webViewLink, created: !old };
      },
    };
  }
  // ---- SharePoint (Microsoft Graph, app-only)
  function sharepoint() {
    const tenant = env.DOCS_MS_TENANT_ID || env.MS_TENANT_ID || '', id = env.DOCS_MS_CLIENT_ID || env.MS_CLIENT_ID || '', secret = env.DOCS_MS_CLIENT_SECRET || env.MS_CLIENT_SECRET || '';
    let tok = null, driveP = null;
    async function token() {
      if (tok && tok.exp > Date.now() + 60e3) return tok.value;
      const j = await http(`https://login.microsoftonline.com/${enc(tenant)}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: id, client_secret: secret, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }) }, 'Microsoft sign-in');
      tok = { value: j.access_token, exp: Date.now() + (j.expires_in || 3000) * 1000 };
      return tok.value;
    }
    const api = async (p, o = {}) => http(p.startsWith('https:') ? p : `https://graph.microsoft.com/v1.0${p}`, { ...o, headers: { authorization: `Bearer ${await token()}`, ...(o.headers || {}) } }, 'SharePoint');
    const drive = () => (driveP ||= (async () => {
      const u = new URL(/^https?:/.test(cfg.parent) ? cfg.parent : `https://${cfg.parent}`);
      const path = (u.pathname.match(/^\/(sites|teams)\/[^/]+/) || [''])[0];
      const site = await api(`/sites/${u.hostname}:${path || '/'}`);
      const d = await api(`/sites/${site.id}/drive`);
      return { id: d.id, site: site.displayName || site.name };
    })().catch((e) => { driveP = null; throw e; }));
    const pathOf = (parts) => parts.map(enc).join('/');
    async function folderPath(category, make) {
      const { id: d } = await drive(); const done = [];
      for (const name of levels(category)) {
        const here = [...done, name];
        try { await api(`/drives/${d}/root:/${pathOf(here)}`); }
        catch (e) {
          if (e.status !== 404) throw e; if (!make) return null;
          await api(done.length ? `/drives/${d}/root:/${pathOf(done)}:/children` : `/drives/${d}/root/children`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, folder: {}, '@microsoft.graph.conflictBehavior': 'replace' }) });
        }
        done.push(name);
      }
      return done;
    }
    const safe = (t) => String(t).replace(/["*:<>?/\\|#%]/g, '-').slice(0, 120);
    return {
      missing: [!tenant && 'DOCS_MS_TENANT_ID', !id && 'DOCS_MS_CLIENT_ID', !secret && 'DOCS_MS_CLIENT_SECRET'].filter(Boolean),
      async check() {
        if (!cfg.parent) return { ok: false, detail: 'Pick the SharePoint site the IT folder goes in.' };
        const { site } = await drive().catch((e) => { throw new Error(e.status === 403 ? 'Signed in, but the Entra app can\'t open that site. Give it Sites.Selected with write on the site (or Sites.ReadWrite.All), with admin consent.' : e.message); });
        return { ok: true, detail: `Connected to the "${site}" SharePoint site${(await folderPath(null, false)) ? ` and its ${cfg.folder} folder` : `; the team makes the ${cfg.folder} folder there with the first fix`}.` };
      },
      async places() { return ((await api('/sites?search=*&$top=50')).value || []).map((s) => ({ value: s.webUrl, label: s.displayName || s.name })); },
      async search(q) {
        const { id: d } = await drive(); const root = await folderPath(null, false); if (!root) return [];
        const j = await api(`/drives/${d}/root:/${pathOf(root)}:/search(q='${enc(String(q).replace(/'/g, "''"))}')`);
        return (j.value || []).filter((x) => x.file).map((x) => ({ id: x.id, title: x.name, url: x.webUrl }));
      },
      async read(itemId) {
        const { id: d } = await drive(); const root = await folderPath(null, false);
        const it = await api(`/drives/${d}/items/${enc(itemId)}`);
        if (!root || !decodeURIComponent(it.parentReference?.path || '').includes(`root:/${root.join('/')}`)) throw new Error('That file isn\'t in the IT folder.');
        const r = await fetchImpl(`https://graph.microsoft.com/v1.0/drives/${d}/items/${enc(itemId)}/content`, { headers: { authorization: `Bearer ${await token()}` } });
        return { title: it.name, url: it.webUrl, text: r.ok ? (await r.text()).slice(0, 20000) : '' };
      },
      async publish({ title, markdown, category }) {
        const { id: d } = await drive(); const folder = await folderPath(category, true);
        const name = `${safe(title)}.md`;
        let existed = true; try { await api(`/drives/${d}/root:/${pathOf([...folder, name])}`); } catch { existed = false; }
        const it = await api(`/drives/${d}/root:/${pathOf([...folder, name])}:/content`, { method: 'PUT', headers: { 'content-type': 'text/markdown' }, body: `# ${title}\n\n${stripFront(markdown)}\n` });
        return { url: it.webUrl, created: !existed };
      },
    };
  }

  const make = { notion, confluence, 'google-drive': drive, sharepoint }[cfg.app];
  const p = make ? make() : null;
  const need = () => {
    if (!p) throw new Error('No docs app is set up. Senior IT picks one in Settings > Guard rails > Documentation (or the setup wizard).');
    if (p.missing.length) throw new Error(`The ${cfg.app} connection isn't finished: add ${p.missing.join(', ')} in Settings > Keys.`);
    return p;
  };
  return {
    config: cfg,
    async status() {
      if (!p) return { ok: false, app: 'none', detail: 'No docs app is set up: new fixes stay in the team\'s own knowledge base.' };
      if (p.missing.length) return { ok: false, app: cfg.app, detail: `Add ${p.missing.join(', ')} first.` };
      try { return { app: cfg.app, folder: cfg.folder, ...(await p.check()) }; } catch (e) { return { ok: false, app: cfg.app, detail: e.message }; }
    },
    places: async () => need().places(),
    search: async (q) => need().search(q),
    read: async (id) => need().read(id),
    async publish({ title, markdown, category }) {
      if (!title || !markdown) throw new Error('Give the title and the article.');
      if (/password\s*[:=]\s*\S|BEGIN [A-Z ]*PRIVATE KEY/i.test(markdown)) throw new Error('That article looks like it has a password or key in it. Remove it and try again.');
      const r = await need().publish({ title: String(title).trim().slice(0, 200), markdown, category });
      return { ...r, app: cfg.app, folder: levels(category).join('/') };
    },
  };
}
