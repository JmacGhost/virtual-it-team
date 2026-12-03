---
name: ticket-triage
description: Classify a new IT ticket from an end user. Sets category, priority P1-P4, SLA and required fields. Use whenever a ticket is created or re-opened.
---

# Ticket triage

## Required fields
`requester` (email), `summary` (one line, user's words), `category`, `priority`, `device` (if known), `channel` (teams | email | portal | claude).

## ITIL record type
Set `itil_record` on every ticket (skill `itil-framework`): `incident` (something broken or degraded), `service_request`
(a standard ask: new starter, access, equipment, how-to), or `event` (a monitoring or security alert not yet judged).
Problems, known errors and changes are opened by their owners, never by triage.

## Categories
| Category | Examples |
|---|---|
| `account-access` | Can't sign in, locked out, MFA lost, password expired |
| `email-calendar` | Outlook not syncing, missing mail, shared mailbox, calendar permissions |
| `teams-collab` | Teams calls, chat, meetings, SharePoint/OneDrive sync, file access |
| `device` | Laptop slow, won't boot, peripherals, docking, printer |
| `network` | Wi-Fi, VPN, internet down |
| `software` | Install request, app crash, licence needed |
| `security` | Phishing reported, suspicious sign-in, lost/stolen device |
| `how-to` | "How do I...?" questions |
| `request` | New starter, leaver, new equipment, access to a group/site |

## Priority matrix
| | One user | Team / department | Whole organisation |
|---|---|---|---|
| **Can't work at all** | P2 | P1 | P1 |
| **Degraded, workaround exists** | P3 | P2 | P1 |
| **Question / request / minor** | P4 | P3 | P3 |

Always **P1**: suspected security incident (compromised account, phishing clicked with credentials entered, lost device with company data).

## SLA targets (business hours)
| Priority | First response | Resolution target |
|---|---|---|
| P1 | 15 min | 4 h |
| P2 | 1 h | 8 h |
| P3 | 4 h | 3 days |
| P4 | 1 day | 5 days |

## Duplicate check
Before creating, run `servicedesk_search` with the requester's email and key words. If an open ticket matches, comment on it instead of creating a new one.
