---
name: kb-lookup
description: Search the IT knowledge base before troubleshooting or replying, and cite the article used. Use for every ticket before running a runbook.
---

# Knowledge base lookup

1. Search with `servicedesk_kb_search` using 2-4 key words from the symptom (for example "outlook offline", "mfa new phone").
2. Search the company docs app for past issues too: if `servicedesk_docs_destination` says `mcp_server` is `docs`, run `docs_search` with the same key words and `docs_read` the best match. Past write-ups there count as KB articles: same matching rules, and cite their link.
3. If an article matches **the exact symptom and platform** (Windows / macOS / iPhone / Android), use it. If it only partly matches, say so in your internal note.
4. In the reply to the user, give the steps in your own short words and add the article's link at the end only if it's a web link (https://...). People can't open file names like `kb/teams-no-audio.md`, so leave those out.
5. If an article is wrong or out of date, note it on the ticket so `kb-authoring` fixes it at closure.

Local KB articles live in `kb/` as Markdown files with front matter `title`, `category`, `tags`, `updated`.
