# Service desk backends

The agents only ever see the `servicedesk_*` tools. The backend behind them is chosen with
`SERVICEDESK_BACKEND` (default `local`). To connect a real service desk app (Jira Service
Management, Freshservice, ServiceNow, Zendesk, Halo...), add `backends/<name>.mjs` exporting
`create<Name>Backend(env)` with these functions and register it in `server.mjs`:

| Function | Purpose |
|---|---|
| `createTicket({summary, description, requester, priority, category, device, channel, assignee})` | Returns the ticket |
| `getTicket(id)` | Ticket with comments |
| `updateTicket(id, {status, priority, category, summary, assignee, device, approval_needed})` | Returns the ticket |
| `addComment(id, {body, visibility: 'public'\|'internal', author})` | Returns the comment |
| `search({query, status, requester, limit})` | List without comments |
| `kbSearch(query)` / `kbSave(fileName, markdown)` | Knowledge base |

Statuses used by the agents: `new, triaged, in_progress, waiting_on_user, escalated, resolved, closed`.
Map them to the app's own states inside the adapter. Keep API keys in environment variables, never in the repo.
