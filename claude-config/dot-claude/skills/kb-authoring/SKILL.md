---
name: kb-authoring
description: Document every fix before a ticket is resolved. New fixes get a KB article published to the company docs app (the Notion or Confluence IT folder, or the docs URL/email); known or recurring fixes link the existing article. Use when closing any ticket you fixed.
---

# KB authoring: every fix is documented

A ticket can't be resolved until it has its documentation link. `servicedesk_document_fix` does it in one call: it saves the article, sends it to wherever the company keeps docs (a docs URL and/or an email address, set up by IT), and puts the link on the ticket.

1. Search first (`servicedesk_kb_search`).
2. **Known or recurring fix** (an article already covers exactly this): call `servicedesk_document_fix` with `ticket_id` and the article's `file_name`, no markdown. If the article needed a correction, pass the corrected `markdown` instead.
3. **New fix** (nothing covers it): write the article (format below), then:
   - Call `servicedesk_docs_destination` with the ticket category. If `mcp_server` is `notion` or `confluence`, publish it there yourself first:
     a. Find the IT folder: the pages named in `path` under `parent` (`notion-search` / `searchConfluence` with CQL `ancestor = <parent id>`, or `listConfluenceContent` for the space). Make any missing level as an empty page under the one above it, named exactly as in `path` (the IT folder, then the category). Search first so the IT folder is never made twice.
     b. Look in that folder for a page with the same title. Update it (`notion-update-page` / `updateConfluenceContent`) if it exists, otherwise create it (`notion-create-pages` / `createConfluenceContent`) with the article body (no front matter).
     c. Keep the page's link.
   - Call `servicedesk_document_fix` with `ticket_id`, `file_name` (kebab-case of the title), `markdown`, and `published_url` (the link from step c, if you made a page). It keeps a copy in the built-in KB and also sends it to any URL/email set up (Google Drive and SharePoint are filed that way).
   - If the docs app fails (not signed in, no access to the parent), still call `servicedesk_document_fix` without `published_url` and tell the Lead.
4. Write for end users: the title is the symptom ("Outlook says 'Working offline'"), not the cause. Use this structure:
```
---
title: <symptom as the user would say it>
category: <triage category>
tags: [a, b, c]
updated: <YYYY-MM-DD>
---
## Applies to
## Quick fix
1. ...
## If that didn't work
## When to contact IT
```
5. Never include names, emails, ticket contents, passwords, codes or keys.
6. The tool's `for_the_person` says what the requester can be given. If the article has a web link, put it in your resolution comment. If not, never mention the file name (they can't open it): write the steps in the message if they need them.
7. Only write inside the IT folder `servicedesk_docs_destination` gives you. Never delete, move or change other pages.
8. If the tool reports `problems` (the docs app, URL or email failed), resolve anyway and tell the Lead, so a person can check the destination.
9. Nothing was fixed (duplicate, spam, cancelled)? Resolve with `no_doc_reason` on `servicedesk_update_ticket` instead.
