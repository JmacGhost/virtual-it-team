---
name: kb-authoring
description: Document every fix before a ticket is resolved. New fixes get a KB article published to the company docs app (the Notion or Confluence IT folder, or the docs URL/email); known or recurring fixes link the existing article. Use when closing any ticket you fixed.
---

# KB authoring: every fix is documented

A ticket can't be resolved until it has its documentation link. `servicedesk_document_fix` does it in one call: it saves the article, sends it to wherever the company keeps docs (a docs URL and/or an email address, set up by IT), and puts the link on the ticket.

1. Search first (`servicedesk_kb_search`).
2. **Known or recurring fix** (an article already covers exactly this): call `servicedesk_document_fix` with `ticket_id` and the article's `file_name`, no markdown. If the article needed a correction, pass the corrected `markdown` instead.
3. **New fix** (nothing covers it): write the article (format below), then:
   - Call `servicedesk_docs_destination` with the ticket category. If `mcp_server` is `docs`, write it to the company docs app first with `docs_publish` (`title`, `markdown`, `category`). It goes into the IT folder senior IT picked (and its category sub-folder), updating the page with the same title if there is one. Keep the link it gives back.
   - Call `servicedesk_document_fix` with `ticket_id`, `file_name` (kebab-case of the title), `markdown`, and `published_url` (the link `docs_publish` gave back, if any). It keeps a copy in the built-in KB and also sends it to any URL/email set up.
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
7. If the tool reports `problems` (the docs app, URL or email failed), resolve anyway and tell the Lead, so a person can check the destination.
8. Nothing was fixed (duplicate, spam, cancelled)? Resolve with `no_doc_reason` on `servicedesk_update_ticket` instead.
