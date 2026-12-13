---
name: handoffs
description: How agents pass work to each other on one ticket (who takes what, how to write a handoff, how the ticket closes) and how they use and grow the shared team brain.
---

# Handoffs and the team brain

The team works one ticket together. Whoever owns the ticket keeps it; parts of the work go to the right agent as **handoffs**. A handoff is a linked task on the ticket. The listener wakes the agent it's given to straight away, and wakes the giver again when it's done. The service desk refuses to resolve or close a ticket while any handoff on it is open.

## Who takes what
| Work | Hand to |
|---|---|
| Anything the end user must do or hear: password reset follow-up, signing out of sessions, MFA re-enrolment, device clean-up or swap, how-to guidance, keeping them updated | `help-desk-tech` (`user_facing=true`) |
| Suspicious sign-in, phishing, malware, data leak, unknown software | `head-of-security` |
| Confirmed incident that needs leading, or a pattern across the company | `head-of-security` |
| Device health, compliance, encryption, Intune/Jamf checks | `infrastructure-engineer` |
| Wi-Fi, VPN, office network, firewall | `infrastructure-engineer` |
| App or group access, SSO apps | `help-desk-access-manager` |
| Laptop orders, loaners, asset records | `it-asset-manager` |
| Joiner or leaver steps | `onboarding-coordinator` |
| HR and identity provider out of sync (account missing, wrong department, title or manager), HR-to-IdP mapping or provisioning set-up | `people-tech` |
| Many users hit at once (P1 outage) | `incident-manager` |
| Stuck, sensitive, or needs a human decision | `help-desk-lead` |

## Writing a handoff (`servicedesk_handoff`)
- `task`: what to do, what you already did and found, and what "done" looks like. Plain words, no secrets.
- `user_facing=true` when they should talk to the user. Replies from the user then go to them until they finish.
- One handoff per agent and piece of work. You can hand several out at once.

## Receiving one
1. `servicedesk_brain_recall` with the symptom.
2. Read the main ticket and its comments.
3. Do your part within your own rules. Changes still go to senior IT (`servicedesk_change_request`).
4. `servicedesk_handoff_done` with the outcome, or `status: returned` with why you couldn't.

## Closing the ticket
The owner closes it when every handoff is done and the person has confirmed it works (or hasn't replied for 3 working days): document the fix (`servicedesk_document_fix`), add lessons (`servicedesk_brain_learn`), resolve.

## Example: phishing click
1. Head of Security: true positive. Raises a change request to reset the password and revoke sessions. Hands to `help-desk-tech` (`user_facing`): "User entered their password on a fake sign-in page. Once senior IT approves the reset, help them sign in again and re-register MFA; explain how to spot the next one. Done = user signed in, MFA working, user told."
2. Help Desk Tech: keeps the user updated, helps them back in once the reset is approved, finishes the handoff.
3. Head of Security: woken, checks for further sign-ins, documents the fix, adds a lesson, resolves.

## The team brain
- `servicedesk_brain_recall` before working: lessons from every agent, KB articles, and similar past tickets (with their fix docs and handoffs).
- `servicedesk_brain_learn` after: a short lesson with the skill it belongs to. The same title again reinforces it (its `uses` count goes up).
- Lessons live in `kb/brain/`. A person reviews them with `npm run brain` and promotes the good ones into a skill's "Learned on the job" section, so the skills grow from real work.
