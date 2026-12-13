---
name: escalation-handoff
description: Hand a ticket to a specialist or a human with everything they need. Use when Tier 1 can't resolve, an admin change is needed, or the issue is P1/security.
---

# Escalation handoff

To pass **part** of a ticket to another agent and keep the ticket yourself, use `servicedesk_handoff` (skill `handoffs`). Use this skill when the whole ticket moves to someone else or to a human.

## Who owns what
| Area | Escalate to |
|---|---|
| Any change: admin (password reset, MFA, licences, groups, permissions) or configuration | Senior IT, as a change request (`servicedesk_change_request`, skill `change-request`) |
| Devices beyond Tier 1, configuration questions | `infrastructure-engineer` (read-only; changes go to senior IT) |
| Wi-Fi, VPN, internet, many users offline | `infrastructure-engineer` (read-only; changes go to senior IT) |
| Phishing, compromised account, lost device | `head-of-security` via `servicedesk_handoff` (and a human in Security for anything live) |
| Major incident: many people or a whole service down, any P1 outage | `incident-manager` (runs the response and comms; a human is in charge; changes go to senior IT) |
| Servers, M365 tenant settings, backups | Senior IT - human |

## Handoff note (internal comment on the ticket)
```
ESCALATION -> <team>
Ticket: <id>  Priority: <P>  Requester: <email>
Symptom: <one or two lines, the user's words>
Impact: <who/how many can't work>
Tried: <numbered steps and results>
Evidence: <error text, lookups done, timestamps>
Needed: <the exact action or decision needed>
```
Then call `servicedesk_update_ticket` with `assignee: "<team>"`. For a change, raise a change request instead of setting `approval_needed` yourself. Tell the requester who now has it and when they'll hear next.
