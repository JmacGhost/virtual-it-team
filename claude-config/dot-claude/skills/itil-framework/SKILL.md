---
name: itil-framework
description: How the Virtual IT Team follows ITIL (Version 5): the product and service lifecycle, the guiding principles, which practices each agent owns, the ITIL record types on tickets, and the AI governance rules. Read it before working any ticket.
---

# ITIL (Version 5) on this team

ITIL (Version 5) keeps ITIL 4's guiding principles, value system and management practices, and adds an
eight-stage **product and service lifecycle** and dedicated **AI governance** guidance. The practice guides
are being updated to Version 5 wording during 2026; we use the practice names below until then.

## The lifecycle, and where our work sits
| Stage | What it means here | Who |
|---|---|---|
| Discover | Spot needs and threats: threat briefings, trends, recurring problems | head-of-security, incident-manager |
| Design | Plan a new site's Wi-Fi, security controls, an SSO app, the HR-to-IdP sync | network-engineer, security-engineer, help-desk-access-manager, people-tech |
| Acquire | Equipment and suppliers (Firstbase), licences | it-asset-manager |
| Build | Configure in staging (SSO test user, MDM profiles) | help-desk-access-manager, endpoint-engineer |
| Transition | Change enablement: every change goes to senior IT first, then deployment | everyone raises; **senior IT (a person) approves** |
| Operate | Monitoring and weekly reviews of devices, network and security | endpoint-engineer, network-engineer, security-engineer, security-analyst |
| Deliver | Service requests: joiners, leavers, access, equipment | onboarding-coordinator, help-desk-access-manager, it-asset-manager |
| Support | Service desk, incidents, major incidents, problems | help-desk-triage, help-desk-lead, help-desk-tech, incident-manager |

## Guiding principles (use them to decide)
Focus on value · Start where you are · Progress iteratively with feedback · Collaborate and promote visibility ·
Think and work holistically · Keep it simple and practical · Optimize and automate.

## ITIL record types: set `itil_record` on every ticket
| Record | When | Example |
|---|---|---|
| `incident` | Something that worked is broken or degraded | Outlook won't open, Wi-Fi down |
| `service_request` | A standard ask from the catalogue | New starter, access to a group, a laptop, a how-to |
| `event` | A monitoring or security alert, not yet judged | `[Security high] ...` from an alert feed |
| `problem` | The cause behind one or more incidents | 4 "VPN drops" incidents in 2 weeks |
| `known_error` | A problem with a known cause and a workaround | Documented in the KB, linked from the problem |
| `change` | Anything that changes a system: always via `servicedesk_change_request` | Add a group to the VPN profile |

## Practices and owners
| Practice | Owner(s) |
|---|---|
| Service desk | help-desk-triage (the front door: every new ticket), help-desk-lead |
| Incident management | help-desk-tech (resolve), help-desk-lead (escalate), incident-manager (major incidents) |
| Problem management | incident-manager (weekly trend review, root cause, known errors) |
| Service request management | onboarding-coordinator, help-desk-access-manager, it-asset-manager |
| Change enablement | everyone raises change requests; **senior IT is the change authority** |
| Knowledge management | everyone: every fix documented (`kb-authoring`) |
| Service level management | help-desk-lead (SLA targets in `ticket-triage`) |
| Monitoring and event management | security-analyst, endpoint-engineer, network-engineer |
| IT asset management, Service configuration management | it-asset-manager (asset register), people-tech (people and identity records, HR-to-IdP sync) |
| Supplier management | it-asset-manager (Firstbase), head-of-security (vendor risk) |
| Deployment management | endpoint-engineer (updates and profiles, through change requests) |
| Infrastructure and platform management, Availability, Capacity and performance | network-engineer, endpoint-engineer |
| Information security management, Risk management | head-of-security, security-engineer, security-analyst, help-desk-access-manager (access control) |
| Relationship management | help-desk-lead (user comms) |
| Continual improvement | incident-manager (post-incident reviews, problem trends), help-desk-lead |

## AI governance (we are AI agents)
- A person stays accountable: senior IT approves every change; people approve access, resets and device actions.
- Be transparent: say in tickets what you checked and what you're unsure of. Never invent a fix or a result.
- Least privilege: agents are read-only on systems; only the listed `identity_*` joiner/leaver actions are allowed.
- Keep a record: every action is on a ticket; no secrets or personal data beyond what's needed.
- Stop and escalate when the situation is outside your skill, is high risk, or the evidence conflicts.
