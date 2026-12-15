// Publishes a KB article to a Confluence space as a page (made the first time, updated after that).
//
// Env: DOCS_CONFLUENCE_SPACE   the space key, e.g. IT (this turns it on)
//      DOCS_CONFLUENCE_PARENT  optional: the id of the page the articles go under
//      DOCS_CONFLUENCE_TOKEN   an Atlassian API token that can read spaces and read and write pages
//                              (falls back to ATLASSIAN_API_TOKEN)
//      DOCS_CONFLUENCE_EMAIL   the Atlassian account that token belongs to (falls back to ATLASSIAN_EMAIL)
//      ATLASSIAN_SITE          yourcompany.atlassian.net
// A classic token works on the site's own address. A token with scopes only works through Atlassian's
// API gateway (api.atlassian.com/ex/confluence/<cloud id>), so on a 401 the gateway is tried once and remembered.
// Scopes a token with scopes needs: read:space:confluence, read:page:confluence, write:page:confluence.

export function confluenceConfig(env) {
  const space = String(env.DOCS_CONFLUENCE_SPACE || '').trim();
  const site = String(env.DOCS_CONFLUENCE_SITE || env.ATLASSIAN_SITE || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').trim();
  return {
    on: !!space,
    space,
    parent: String(env.DOCS_CONFLUENCE_PARENT || '').trim(),
    site,
    email: String(env.DOCS_CONFLUENCE_EMAIL || env.ATLASSIAN_EMAIL || '').trim(),
    token: String(env.DOCS_CONFLUENCE_TOKEN || env.ATLASSIAN_API_TOKEN || '').trim(),
  };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Inline markdown (code, bold, italics, links) to Confluence storage format.
function inline(s) {
  const parts = String(s).split(/(`[^`]+`)/);
  return parts.map((p) => {
    if (/^`[^`]+`$/.test(p)) return `<code>${esc(p.slice(1, -1))}</code>`;
    return esc(p)
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, t, u) => `<a href="${u}">${t}</a>`)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  }).join('');
}

// A KB article in markdown (front matter dropped) to Confluence storage format.
export function markdownToStorage(md) {
  const body = String(md || '').replace(/^---\n[\s\S]*?\n---\n?/, '');
  const out = [];
  let list = null, para = [], code = null, table = null;
  const flushPara = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  // a markdown table: | a | b | rows, the second row |---|---| marks the first as the header
  const cellsOf = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  const flushTable = () => {
    if (!table) return;
    const rows = table.filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c)));
    const head = table.length > 1 && table[1].every((c) => /^:?-{2,}:?$/.test(c));
    out.push(`<table><tbody>${rows.map((r, i) => `<tr>${r.map((c) => (head && i === 0 ? `<th>${inline(c)}</th>` : `<td>${inline(c)}</td>`)).join('')}</tr>`).join('')}</tbody></table>`);
    table = null;
  };
  const flushList = () => { if (list) { out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; } };
  for (const raw of body.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (code) {
      if (/^```/.test(line)) { out.push(`<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[${code.join('\n').replace(/]]>/g, ']]]]><![CDATA[>')}]]></ac:plain-text-body></ac:structured-macro>`); code = null; } else code.push(raw);
      continue;
    }
    if (/^```/.test(line)) { flushPara(); flushList(); flushTable(); code = []; continue; }
    if (/^\s*\|.*\|\s*$/.test(line)) { flushPara(); flushList(); (table ||= []).push(cellsOf(line)); continue; }
    flushTable();
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const ul = line.match(/^\s*[-*+]\s+(.*)$/);
    if (h) { flushPara(); flushList(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); }
    else if (ol || ul) {
      flushPara();
      const tag = ol ? 'ol' : 'ul';
      if (list && list.tag !== tag) flushList();
      if (!list) list = { tag, items: [] };
      list.items.push((ol || ul)[1]);
    } else if (!line.trim()) { flushPara(); flushList(); }
    else { flushList(); para.push(line.trim()); }
  }
  if (code) out.push(`<pre>${esc(code.join('\n'))}</pre>`);
  flushPara(); flushList(); flushTable();
  return out.join('\n');
}

export function createConfluencePublisher(env, { fetchImpl = fetch } = {}) {
  const cfg = confluenceConfig(env);
  let base = null; // the API address that worked: the site's, or the gateway's

  function missing() {
    const m = [];
    if (!cfg.site) m.push('ATLASSIAN_SITE');
    if (!cfg.email) m.push('DOCS_CONFLUENCE_EMAIL (or ATLASSIAN_EMAIL)');
    if (!cfg.token) m.push('DOCS_CONFLUENCE_TOKEN');
    return m;
  }

  async function call(method, p, body) {
    const auth = 'Basic ' + Buffer.from(`${cfg.email}:${cfg.token}`).toString('base64');
    const go = async (b) => fetchImpl(`${b}${p}`, { method, headers: { authorization: auth, accept: 'application/json', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    let res;
    if (base) res = await go(base);
    else {
      res = await go(`https://${cfg.site}/wiki`);
      if (res.status === 401) {
        // a token with scopes: Atlassian only takes it through the gateway, which needs the site's cloud id
        const info = await fetchImpl(`https://${cfg.site}/_edge/tenant_info`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
        if (info?.cloudId) {
          const gw = `https://api.atlassian.com/ex/confluence/${info.cloudId}/wiki`;
          const again = await go(gw);
          if (again.status !== 401) { base = gw; res = again; }
        }
      } else base = `https://${cfg.site}/wiki`;
    }
    const text = await res.text();
    if (!res.ok) {
      const hint = res.status === 401 ? ' The token was refused: it needs the scopes read:space:confluence, read:page:confluence and write:page:confluence (or use a classic API token).'
        : res.status === 403 ? ' The account can\'t add pages to that space.' : '';
      throw new Error(`Confluence ${method} ${p.split('?')[0]} -> ${res.status}.${hint}`);
    }
    return text ? JSON.parse(text) : null;
  }

  let spaceId = null;
  return {
    config: cfg,
    async publish({ title, markdown, ticketId }) {
      const need = missing();
      if (need.length) throw new Error(`Confluence needs ${need.join(', ')}`);
      if (!spaceId) {
        const s = await call('GET', `/api/v2/spaces?keys=${encodeURIComponent(cfg.space)}&limit=1`);
        spaceId = s?.results?.[0]?.id;
        if (!spaceId) throw new Error(`There's no Confluence space with the key ${cfg.space} (or the account can't see it).`);
      }
      const footer = `<p><em>Written by the Virtual IT Team${ticketId ? ` from ticket ${esc(ticketId)}` : ''}. Changes to this page are kept, and the team updates it when the fix changes.</em></p>`;
      const value = `${markdownToStorage(markdown)}\n${footer}`;
      const found = await call('GET', `/api/v2/pages?space-id=${spaceId}&title=${encodeURIComponent(title)}&status=current&limit=1`);
      const page = found?.results?.[0];
      const saved = page
        ? await call('PUT', `/api/v2/pages/${page.id}`, { id: page.id, status: 'current', title, body: { representation: 'storage', value }, version: { number: (page.version?.number || 1) + 1, message: ticketId ? `Updated from ${ticketId}` : 'Updated by the Virtual IT Team' } })
        : await call('POST', '/api/v2/pages', { spaceId, status: 'current', title, ...(cfg.parent ? { parentId: cfg.parent } : {}), body: { representation: 'storage', value } });
      const webui = saved?._links?.webui || `/spaces/${cfg.space}/pages/${saved?.id}`;
      return { link: `https://${cfg.site}/wiki${webui}`, id: saved?.id, updated: !!page };
    },
  };
}
