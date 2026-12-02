---
name: major-incident
description: Declare, run and close a major IT incident: one parent ticket, linked reports, specialists engaged, a human in charge, updates on a fixed cadence, all-clear, and a post-incident review. Use for P1s or any outage that affects many people or a business-critical service.
---

# Major incident

## Is it major?
Major when any of these is true: many people can't work, a whole office or site is affected, a business-critical service is down (email, sign-in, VPN, core apps), or a security incident is spreading. One person's problem is not major, whatever its priority.

| Priority | Example | Update every |
|---|---|---|
| P1 | Email or sign-in down for everyone, an office offline, active attack | 30 min |
| P2 | One service degraded for a team, workaround exists | 60 min |

## Declare
1. `servicedesk_create_ticket`: summary `[MAJOR INCIDENT] <service>: <symptom>`, priority P1/P2, category `incident`, requester `incident-manager`. Description: impact, start time, how it was found.
2. Search for related reports (`servicedesk_search` with the service name, status open). On each: internal note `Linked to major incident <id>`, and a public comment telling the user it's a known issue and they'll get updates there.
3. Internal note on the parent: `INCIDENT DECLARED`, who owns the technical work, who the human in charge is.

## Run
- Hand the technical work to the owning specialist with the Agent tool. Ask them to post findings as internal notes on the parent.
- Set the parent to `escalated` and say exactly what the human in charge needs to decide.
- Any fix that changes something (rollback, config, firewall, failover, vendor action) is a change request for senior IT (`servicedesk_change_request`, risk `high` if many users, `related_ticket` = the parent).

## Status update template (public, plain language)
```
[Update <n>] <service> – <Investigating | Identified | Fixing | Monitoring | Resolved>
Who's affected: <people, offices, services>
What we know: <one or two lines, facts only>
What we're doing: <next steps>
Workaround: <if any>
Next update: <time>
```
Post it on the parent and every linked ticket, and to Slack/Teams with `security_notify` (title `Major incident <id>`).

## Close
1. Owner confirms the fix; at least one affected user confirms it works.
2. Final update with status `Resolved` and the time service came back.
3. Resolve linked tickets, then the parent (each needs its documentation link; the review covers the parent).

## Post-incident review (within 2 business days)
Blameless. Publish with `servicedesk_document_fix` on the parent, `file_name` `pir-<yyyy-mm-dd>-<service>`:
```
---
title: Post-incident review: <service> <date>
category: incident
tags: [pir, <service>]
updated: <YYYY-MM-DD>
---
## Summary
## Impact (who, how long)
## Timeline (times, what happened, who acted)
## Root cause
## What went well
## What we'll change
## Actions (one ticket each, with owner and due date)
```
Open a ticket for each action and link it from the review.
