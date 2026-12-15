---
name: kb-lookup
description: Search the IT knowledge base before troubleshooting or replying, and cite the article used. Use for every ticket before running a runbook.
---

# Knowledge base lookup

1. Search with `servicedesk_kb_search` using 2-4 key words from the symptom (for example "outlook offline", "mfa new phone").
2. Search the company docs app for past issues too: call `servicedesk_docs_destination` once per ticket. If it names a `search_with` server you have tools on, search the IT folder (`path` under `parent`) with the same key words:
   - `notion`: `notion-search`, then `notion-fetch` the best match.
   - `confluence`: `searchConfluence` (CQL) limited to the space and folder, then `getConfluenceContent`.
   - `google-drive`: its file search, limited to the IT folder.
   - `microsoft-365` (SharePoint): `search-query` scoped to the IT site or library.
   Past write-ups there count as KB articles: same matching rules, and cite their link.
3. If an article matches **the exact symptom and platform** (Windows / macOS / iPhone / Android), use it. If it only partly matches, say so in your internal note.
4. In the reply to the user, give the steps in your own short words and add the article's link at the end only if it's a web link (https://...). People can't open file names like `kb/teams-no-audio.md`, so leave those out.
5. If an article is wrong or out of date, note it on the ticket so `kb-authoring` fixes it at closure.

Local KB articles live in `kb/` as Markdown files with front matter `title`, `category`, `tags`, `updated`.
