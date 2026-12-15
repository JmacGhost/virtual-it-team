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
//   DOCS_CONFLUENCE_SPACE  a Confluence space key: each article becomes a page there (see confluence-docs.mjs).
//   DOCS_LINK_BASE      where people can read the docs, e.g. a SharePoint or Confluence folder link.
//                       The link becomes <DOCS_LINK_BASE>/<file>, unless the URL above replied with its own.
import fs from 'node:fs';
import path from 'node:path';
import { createConfluencePublisher } from './confluence-docs.mjs';

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

export function docsConfig(env) {
  const emails = String(env.DOCS_PUBLISH_EMAIL || '').split(',').map((s) => s.trim()).filter(Boolean);
  return { url: env.DOCS_PUBLISH_URL || '', token: env.DOCS_PUBLISH_TOKEN || '', emails, linkBase: (env.DOCS_LINK_BASE || '').replace(/\/$/, '') };
}

export function createDocPublisher({ env = {}, dataDir, kbDir, sendEmail, fetchImpl = fetch }) {
  const cfg = docsConfig(env);
  const confluence = createConfluencePublisher(env, { fetchImpl });
  const registry = path.join(dataDir, 'kb-links.json');
  const links = () => readJson(registry, {});
  const remember = (file, entry) => {
    const all = links();
    all[file] = { ...(all[file] || {}), ...entry };
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(registry, JSON.stringify(all, null, 2));
  };
  // the title from the front matter, without the quotes YAML allows around it
  const titleOf = (md, file) => (md.match(/^title:\s*(.+)$/m) || [, file])[1].trim().replace(/^(["'])(.*)\1$/, '$2');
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
    async publish({ file, markdown, ticketId }) {
      const title = titleOf(markdown, file);
      const out = { file, title, link: localLink(file), sent_to: [], problems: [] };
      if (cfg.url) {
        try {
          const res = await fetchImpl(cfg.url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) },
            body: JSON.stringify({ title, file, markdown, ticket: ticketId || null, source: 'virtual-it-team' }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const j = await res.json().catch(() => null);
          const url = j && (j.url || j.link || j.webUrl);
          if (url) out.link = url;
          out.sent_to.push('docs URL');
        } catch (e) { out.problems.push(`docs URL: ${e.message}`); }
      }
      if (confluence.config.on) {
        try {
          const page = await confluence.publish({ title, markdown, ticketId });
          out.link = page.link;
          out.sent_to.push(`Confluence (${confluence.config.space}${page.updated ? ', page updated' : ', new page'})`);
        } catch (e) { out.problems.push(`Confluence: ${e.message}`); }
      }
      for (const to of cfg.emails) {
        try {
          const r = await sendEmail({ template: 'kb-article', to, ticketId, vars: { title, link: out.link, ticket: ticketId || '-', markdown } });
          out.sent_to.push(`${to}${r?.mode === 'simulated' ? ' (simulated, saved to data/outbox)' : ''}`);
        } catch (e) { out.problems.push(`email ${to}: ${e.message}`); }
      }
      if (!cfg.url && !cfg.emails.length && !confluence.config.on) out.note = 'No docs destination set yet (DOCS_CONFLUENCE_SPACE, DOCS_PUBLISH_URL or DOCS_PUBLISH_EMAIL), so it is saved in kb/ only.';
      remember(file, { title, link: out.link, published_at: new Date().toISOString(), ticket: ticketId || null });
      return out;
    },
  };
}
