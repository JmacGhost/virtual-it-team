// Fix documentation: every fix that isn't already in the KB gets written up, saved, and sent to
// wherever the company keeps its docs. The ticket gets the link.
//
// Destinations (set any or all in .env; with none set, the doc stays in kb/ on this machine):
//   DOCS_PUBLISH_URL    a URL the doc is POSTed to as JSON (Power Automate, Zapier, Make, n8n, or your
//                       own endpoint that files it in Confluence, SharePoint, Notion, Google Drive...).
//                       If the reply is JSON with url / link / webUrl, that becomes the ticket's link.
//   DOCS_PUBLISH_TOKEN  optional, sent as "Authorization: Bearer <token>" to that URL.
//   DOCS_PUBLISH_EMAIL  one or more addresses (comma-separated) the doc is emailed to, through the
//                       company mailbox (Microsoft 365 or Gmail). Saved to data/outbox/ until email is live.
//   DOCS_LINK_BASE      where people can read the docs, e.g. a SharePoint or Confluence folder link.
//                       The link becomes <DOCS_LINK_BASE>/<file>, unless the URL above replied with its own.
//   DOCS_APP            notion | confluence | google-drive | sharepoint (Settings > Guard rails > Documentation).
//                       Notion and Confluence: the agents write the page themselves through that app's MCP server
//                       and pass its link here. Google Drive / SharePoint: searched through their read-only MCP
//                       servers; new docs are filed by DOCS_PUBLISH_URL (the payload says which folder).
//   DOCS_PARENT         where the IT folder lives: Confluence space key or parent page link, Notion parent
//                       page link, Drive folder link or SharePoint site/library link.
//   DOCS_IT_FOLDER      the IT folder (or path, e.g. "IT/Infrastructure") made under DOCS_PARENT. Default "IT Documentation".
//   DOCS_FOLDER_LAYOUT  by-category (a sub-folder per ticket category, the default) or flat.
import fs from 'node:fs';
import path from 'node:path';

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

export function docsConfig(env) {
  const emails = String(env.DOCS_PUBLISH_EMAIL || '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    url: env.DOCS_PUBLISH_URL || '', token: env.DOCS_PUBLISH_TOKEN || '', emails, linkBase: (env.DOCS_LINK_BASE || '').replace(/\/$/, ''),
    app: DOCS_APPS.includes(String(env.DOCS_APP || '').toLowerCase()) ? String(env.DOCS_APP).toLowerCase() : 'none', parent: env.DOCS_PARENT || '',
    folder: String(env.DOCS_IT_FOLDER || '').replace(/^\/+|\/+$/g, '') || 'IT Documentation', layout: env.DOCS_FOLDER_LAYOUT === 'flat' ? 'flat' : 'by-category',
  };
}

export const DOCS_APPS = ['none', 'notion', 'confluence', 'google-drive', 'sharepoint'];
// the MCP server (its name in Settings) the agents search each docs app with, and the one they write pages with
const SEARCH_WITH = { notion: 'notion', confluence: 'confluence', 'google-drive': 'google-drive', sharepoint: 'microsoft-365' };
const WRITE_WITH = { notion: 'notion', confluence: 'confluence' };

// Where an article goes in the company's docs app: <parent> / <IT folder> [/ <Category>].
export function docsDestination(cfg, category) {
  const section = cfg.layout === 'by-category' && category ? String(category).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '';
  return {
    app: cfg.app, parent: cfg.parent || null, folder: cfg.folder, path: [cfg.folder, section].filter(Boolean).join('/'),
    mcp_server: WRITE_WITH[cfg.app] || null, // the agent makes the page there and passes its link as published_url
    search_with: SEARCH_WITH[cfg.app] || null,
  };
}

export function createDocPublisher({ env = {}, dataDir, kbDir, sendEmail, fetchImpl = fetch }) {
  const cfg = docsConfig(env);
  const registry = path.join(dataDir, 'kb-links.json');
  const links = () => readJson(registry, {});
  const remember = (file, entry) => {
    const all = links();
    all[file] = { ...(all[file] || {}), ...entry };
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(registry, JSON.stringify(all, null, 2));
  };
  const titleOf = (md, file) => (md.match(/^title:\s*(.+)$/m) || [, file])[1].trim();
  const localLink = (file) => (cfg.linkBase ? `${cfg.linkBase}/${file}` : `kb/${file}`);

  const isWeb = (l) => /^https?:\/\//i.test(l || '');
  // a link saved before the docs had a web address doesn't hide the address they have now
  const linkFor = (file) => { const l = links()[file]?.link; return isWeb(l) ? l : localLink(file); };

  return {
    config: cfg,
    linkFor,
    // What the agent may tell the person about an article.
    forPerson: (link) => (isWeb(link) ? `You can give the person this link: ${link}` : 'This article has no web address, so the person can\'t open it. Leave its file name out of your reply; if they need the steps, write them in the message.'),
    // A message to a person: an article's file name becomes its web link. Without one they couldn't open it, so it's refused.
    publicText(body) {
      return String(body ?? '').replace(/https?:\/\/\S+|[\w./-]*[\w-]\.md\b/gi, (m) => {
        if (/^https?:/i.test(m)) return m;
        const file = path.basename(m);
        if (!/(^|\/)kb\//i.test(m) && !fs.existsSync(path.join(kbDir, file))) return m; // not one of our articles
        const link = linkFor(file);
        if (isWeb(link)) return link;
        throw new Error(`The person can't open "${m}": it's a file on our side, not a web page. Send the message again without it. If they need the steps, write them in the message.`);
      });
    },

    // Sends a saved article to every destination set up. Returns the link to put on the ticket.
    async publish({ file, markdown, ticketId, publishedUrl }) {
      const title = titleOf(markdown, file);
      const dest = docsDestination(cfg, (markdown.match(/^category:\s*(.+)$/m) || [])[1]?.trim());
      const out = { file, title, link: publishedUrl || localLink(file), sent_to: publishedUrl ? [`${dest.app} (${dest.path})`] : [], problems: [] };
      if (cfg.url) {
        try {
          const res = await fetchImpl(cfg.url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) },
            body: JSON.stringify({ title, file, markdown, ticket: ticketId || null, source: 'virtual-it-team', app: dest.app, parent: dest.parent, folder: dest.path }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const j = await res.json().catch(() => null);
          const url = j && (j.url || j.link || j.webUrl);
          if (url && !publishedUrl) out.link = url;
          out.sent_to.push('docs URL');
        } catch (e) { out.problems.push(`docs URL: ${e.message}`); }
      }
      for (const to of cfg.emails) {
        try {
          const r = await sendEmail({ template: 'kb-article', to, ticketId, vars: { title, link: out.link, ticket: ticketId || '-', markdown } });
          out.sent_to.push(`${to}${r?.mode === 'simulated' ? ' (simulated, saved to data/outbox)' : ''}`);
        } catch (e) { out.problems.push(`email ${to}: ${e.message}`); }
      }
      if (!publishedUrl && dest.mcp_server) out.problems.push(`The docs app is ${dest.app} but no published_url was passed: make the page in ${dest.path} with the ${dest.mcp_server} MCP server first`);
      if (!cfg.url && !cfg.emails.length && !publishedUrl) out.note = 'No docs destination set yet (DOCS_PUBLISH_URL / DOCS_PUBLISH_EMAIL), so it is saved in kb/ only.';
      remember(file, { title, link: out.link, published_at: new Date().toISOString(), ticket: ticketId || null });
      return out;
    },
  };
}
