---
name: problem-management
description: ITIL problem management. Find recurring incidents, open a problem record, find the root cause, record a known error with its workaround, and get the permanent fix through change enablement. Use weekly and after every major incident.
---

# Problem management

## Find problems (weekly, and after each major incident)
1. `servicedesk_trends` for the last 14 days. Each candidate is a group of incidents with the same category and symptom.
2. A candidate with **3 or more incidents**, any major incident, or one incident with a big impact becomes a problem.
3. `servicedesk_search` for an open problem on the same thing first. If there is one, add the new incidents to it (internal note). Never open two problems for one cause.

## Open the problem record
`servicedesk_create_ticket` with `itil_record: "problem"`, category the same as the incidents, requester `incident-manager`,
summary `[PROBLEM] <symptom>, <n> incidents in <days> days`, and the incident ids in the description. Internal note on each incident: `Linked to problem <id>`.

## Investigate
- Hand the technical digging to the specialist who owns that area (network-engineer, endpoint-engineer, security-engineer...) with the Agent tool. Ask for evidence, not guesses.
- Write the root cause as an internal note: what failed, why, since when. If unknown, say so and what would prove it.

## Known error
When the cause and a workaround are known: set `itil_record: "known_error"` on the problem, and publish the workaround with `servicedesk_document_fix` (`kb-authoring`). Triage can then answer the next report from the KB straight away.

## Permanent fix
The fix is a change: raise `servicedesk_change_request` with `related_ticket` = the problem. Senior IT decides. Once it's in and two weeks pass with no new incidents, resolve the problem with its documentation link.
