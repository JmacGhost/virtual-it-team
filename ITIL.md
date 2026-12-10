# ITIL (Version 5) on the Virtual IT Team

The team follows the ITIL (Version 5) structure. Version 5 keeps ITIL 4's guiding principles, value system and
management practices, adds an eight-stage **product and service lifecycle** (Discover, Design, Acquire, Build,
Transition, Operate, Deliver, Support) and a separate **AI governance** publication. The practice guides are being
updated to Version 5 wording during 2026, so the practice names below are the current ones.
The agents' working copy of this is the `itil-framework` skill.

## Agents, practices and lifecycle stages
| Agent | ITIL practices | Lifecycle |
|---|---|---|
| Source of Truth (people and equipment records) | Service configuration and workforce records: where joiners and leavers begin | Support |
| help-desk-triage | Service desk, Incident management (log, categorise, prioritise), Service request management (route), Knowledge management | Support |
| help-desk-lead | Service desk (supervision), Service level management, Incident management (escalation), Relationship management, Continual improvement | Support, Deliver |
| help-desk-tech | Incident management (resolve), Service request management (fulfil), Knowledge management | Support |
| help-desk-access-manager | Service request management (access), Information security management (access control), Change enablement (SSO) | Deliver, Build, Transition |
| onboarding-coordinator | Service request management (joiners and leavers), Relationship management | Deliver |
| people-tech | Service configuration management (people and identity records), Information security management (account lifecycle), Service request management (HR-driven changes) | Design, Build, Operate |
| it-asset-manager | IT asset management, Service configuration management, Supplier management | Acquire, Deliver |
| endpoint-engineer | Monitoring and event management, Deployment management, Infrastructure and platform management | Operate, Transition |
| network-engineer | Infrastructure and platform management, Availability, Capacity and performance, Monitoring and event management | Design, Operate |
| security-analyst | Information security management (events and incidents), Monitoring and event management | Operate, Support |
| security-engineer | Information security management (controls, vulnerabilities), Risk management | Design, Operate |
| head-of-security | Information security management (governance), Risk management, Supplier management (vendor risk) | Discover |
| incident-manager | Incident management (major incidents), Problem management, Continual improvement | Support, Discover |
| **Senior IT (people)** | **Change enablement: the change authority.** Every change waits for their approval | Transition |

## Records on tickets
Every ticket carries an ITIL record type (`itil_record`, stored as `meta.itil`): `incident`, `service_request`,
`event`, `problem`, `known_error` or `change`. Triage sets incident, service request or event. Problems and known
errors are opened by the Incident Manager. Changes only come from `servicedesk_change_request`; the service desk
refuses to mark anything else as a change.

## Problem management
Once a week (`VIT_PROBLEM_REVIEW_EVERY_HOURS`, default 168) and after every major incident, the Incident Manager runs
`servicedesk_trends`: incidents from the last 14 days grouped by category and symptom. Three or more of the same
becomes a problem record. The root cause goes on the problem, the workaround is published to the KB as a known error,
and the permanent fix is raised as a change for senior IT.

## Access and SSO (Service request management, Change enablement)
The Help Desk Access Manager owns the naming rules for apps and groups (`<co>-<app>`, `<co>-app-<app>-users|admins`,
`<co>-dept-<team>`, set by `VIT_NAME_PREFIX`) and checks them on every request. A new app starts as a change
request that names its owner. Once senior IT approves both, it follows a test-first transition: a hidden
`<co>-<app>-test` copy with a test user, the owner's "test passed", then a release change for senior IT. After the
release the owner approves access. The app register (Settings, Apps and owners) keeps every owner, approval and grant.

## Working together: handoffs (Service value chain)
One ticket, many hands. The agent who owns a ticket hands parts of the work to others with `servicedesk_handoff`
(skill `handoffs`), in any direction: the Security Analyst hands the user-facing follow-up after a phishing click to
the Help Desk Tech, the Tech hands a suspicious pop-up to Security, anyone hands a device check to the Endpoint
Engineer. Each handoff is a linked task; the listener wakes the receiver at once and wakes the giver again when it's
done (`servicedesk_handoff_done`). With `user_facing=true` the receiver becomes the user's contact until the ticket
closes. The service desk refuses to resolve a ticket while any handoff on it is open. Handoffs never get around
approvals: changes still go to senior IT.

## Knowledge management and continual improvement: the team brain
Every agent recalls before working (`servicedesk_brain_recall`: lessons, KB articles, similar past tickets with their
fix docs and handoffs) and teaches after (`servicedesk_brain_learn`). Lessons live in `kb/brain/`; repeating one
reinforces it. A person reviews them with `npm run brain` and promotes good ones into a skill's "Learned on the job"
section (`npm run brain -- promote <id>`), so the skills grow from real work with a human deciding what sticks.

## AI governance
People stay accountable: senior IT approves every change, and people approve access, resets and device actions.
Agents are read-only on systems, say what they checked, never invent a result, keep every action on a ticket, and
escalate anything high-risk or unclear.
