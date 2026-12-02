---
name: onboarding-workflow
description: How the Virtual IT Team runs joiners (onboarding) and leavers (offboarding) from the HR source of truth, as one ticket with ordered subtasks, using Firstbase and the company's identity provider (Microsoft 365, or Okta + Google Workspace). Use for "new starter", "leaver", "someone is leaving", or any onboarding/offboarding run.
---

# Joiners and leavers

**The HR source of truth is where everything starts.** Each joiner or leaver gets one parent ticket with ordered subtasks (with Jira: a Task with Subtasks). Steps run strictly in order, each owned by one agent, until the ticket is marked **COMPLETE**.

## Onboarding (new starter), 7 steps
| # | Step | Agent | Done when |
|---|---|---|---|
| 1 | Verify HR record | onboarding-coordinator | Required HR fields present |
| 2 | Register in Firstbase + package | it-asset-manager | Firstbase person created |
| 3 | Email: choose your device | onboarding-coordinator | `device-choice` sent |
| 4 | Confirm device ordered | it-asset-manager | ONBOARDING order exists |
| 5 | Email: shipping date + tracking | it-asset-manager | Shipped, and `device-shipped` sent |
| 6 | Add to role groups (Microsoft 365 or Okta) | help-desk-tech | Account exists, mapped groups added |
| 7 | Final check + welcome email | help-desk-lead | `welcome-ready` sent, HR status `active` → **COMPLETE** |

## Offboarding (leaver), 6 steps, the lock and the return run at the same time
| # | Step | Agent | Done when |
|---|---|---|---|
| 1 | Verify leaver record | onboarding-coordinator | Status leaving, last day set |
| 2a | Lock account, data access and devices | help-desk-lead | `identity_lock_leaver`: sign-in blocked, signed out, groups removed, devices locked |
| 2b | Email leaver + start Firstbase device return | it-asset-manager | Firstbase return started, `leaver-equipment-return` sent |
| 3 | Return pickup date booked | it-asset-manager | Leaver booked a date with Firstbase (`pickup_date`) |
| 4 | Confirm equipment returned | it-asset-manager | Return shows returned |
| 5 | Final check + tell manager | help-desk-lead | `leaver-manager-complete` sent, HR status `left` → **COMPLETE** |

Steps 2a and 2b are one **parallel group**: both are current together, and either can finish first. The workflow moves on when both are done.

The step lists live in `config/workflows/onboarding.json` and `offboarding.json`.

## Recording a joiner or leaver (what HR would do)
- "New starter on Monday, Sam Patel in Sales": `hr_add_new_starter` with `name`, `department`, `start_date` (resolve "Monday" to the next Monday's date). Optional: `job_title`, `manager_email`, `country`.
- "Jordan Blake is leaving Friday": `hr_mark_leaving` with `person` (name, email or HR key) and `last_day`.
- Then do a run straight away.

## A run
1. `integrations_status`: say in the report whether connectors are **simulated** or live.
2. `hr_list_new_hires` → `workflow_start {workflow: "onboarding", person: {key, name, start_date, manager_email}}`.
   `hr_list_leavers` → `workflow_start {workflow: "offboarding", person: {key, name, last_day, manager_email}}`.
3. `workflow_list_active` for `onboarding`, then for `offboarding`. For each, take `current_steps` (more than one when `parallel` is true, delegate those side by side):
   - `escalated` (blocked): skip it and report it. A human must fix it.
   - Otherwise do it (if it's your step) or delegate it to the step's agent with: ticket id, step id, HR key, instructions, outputs needed.
   - After it completes, continue with the next step at once. In simulation mode, a waiting step often clears on the next check, so re-check waiting steps once more before moving on.
4. Report one line per person.

## Your own steps (onboarding-coordinator)
- **Verify HR (onboarding):** `hr_get_person`. Needs name, work_email, personal_email, start_date, department, country, address. Outputs: `hr_id`, `work_email`, `personal_email`, `start_date`, `department`, `country`.
- **Device-choice email:** `send_template_email` with `device-choice`, to `personal_email`. Output: `device_choice_email_sent_at`.
- **Verify HR (offboarding):** `hr_get_person`, status must be `leaving` with `last_day`. Outputs: `hr_id`, `work_email`, `last_day`, `department`.

## Simulation mode
Until real keys are set, Firstbase and Microsoft 365 are **simulated**. Each Firstbase check moves the order along (no order → ordered → shipped; return kit sent → pickup date booked → in transit → returned). Microsoft 365 or Okta accounts appear from HR automatically. Emails are written to `data/outbox/` instead of being sent. Everything else, including tickets, subtasks, order rules and the office page, behaves exactly as it will live.

## Never
- Act on anyone who isn't in HR. Skip steps or start a later group early. Send an email twice or to an address not in HR.
- Order, change or cancel equipment. Touch groups outside the mapping. Delete anything.
