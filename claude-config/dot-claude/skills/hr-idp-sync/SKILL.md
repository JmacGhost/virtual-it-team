---
name: hr-idp-sync
description: How People Tech connects the HR source of truth (HiBob, BambooHR, others) to the identity provider (Okta, Microsoft Entra ID, Google Workspace) so people data syncs automatically: the design, the attribute mapping, health checks for drift, and how changes are proposed. Use for HR-to-IdP sync set-up, sync errors, mismatched HR and IdP data, or changes to the mapping.
---

# HR to identity provider sync

**HR is the source of truth. The IdP follows it.** A person is created, changed and disabled in HR; the sync carries it into the IdP. Nobody edits the IdP by hand to match HR.

The company's design lives in `config/hr-idp-sync.json`: which HR platform, which IdP, how they connect, the attribute mapping and the timing. Read it before any work, and keep it up to date through approved changes.

## How the two are usually connected
Use the IdP's or HR platform's own connector before anything custom. Check the vendor's current admin guide for exact steps, because these screens change.
| HR | IdP | Usual connection |
|---|---|---|
| BambooHR or HiBob | Okta | The HR app in Okta's catalog as a profile source ("HR as a source"): Okta imports people from HR and creates or deactivates their Okta accounts |
| BambooHR or HiBob | Microsoft Entra ID | Entra inbound provisioning (API-driven), or the HR platform's own Entra integration |
| BambooHR or HiBob | Google Workspace | Through Okta or Entra if one is in front of Google; otherwise the HR platform's Google integration |
| Any other | Any | The HR platform's SCIM or provisioning app, or the IdP's API-driven inbound provisioning, fed from an HR report |

When both Okta and Google are used, HR feeds Okta and Okta pushes to Google. Only one system writes each field.

## Built in: BambooHR and the HR sync to Entra
- **BambooHR as the source of truth** (`HR_PROVIDER=bamboohr`, Settings > Keys > BambooHR API): the team reads BambooHR through its API with an API key, so it works without a BambooHR app (and on a trial). People are keyed `BHR-<BambooHR id>`. Status comes from BambooHR's dates: a hire date in the future is `hired`, a termination date ahead is `leaving`, past it or Inactive is `left`. HR adds and changes people in BambooHR; `hr_add_new_starter` and `hr_mark_leaving` refuse.
- **Accounts in Entra without inbound provisioning** (Entra ID Free has none): the HR sync (`hrsync_*`, its own Entra app with only User.ReadWrite.All) creates each account from the HR record after senior IT approves it. Sign-in name = HR work email in the company domain, or `first.last@<HRSYNC_UPN_DOMAIN or VIT_COMPANY_DOMAIN>`. `employeeId` = the HR key, so later checks match on it, never on name.

## The attribute mapping
The default is in `config/hr-idp-sync.json` under `attributes`. The rules:
- **Work email and username** come from the naming rules (`naming_rules`), made once at creation and never changed by a name change unless senior IT approves.
- **Employee id** (HR key) is the join key. Never match on name.
- **Department** drives the department groups in the group mapping file. A department in HR with no group mapping is a mapping gap: report it, don't guess.
- **Manager** must be someone who exists in the IdP; if not, flag it.
- **Status and dates**: hired with a start date creates the account ahead of time (`create_days_before_start`), active enables it, leaving with a last day disables it at the end of that day. Disabling stays with the leaver workflow (`identity_lock_leaver`) unless senior IT approved automatic disabling.
- Personal data the IdP doesn't need (home address, salary, personal email, date of birth) is never mapped.

## Health check (run when asked, or when a sync ticket comes in)
1. `integrations_status`: which HR and IdP are live or simulated. Say so in the report.
2. List everyone in HR (`hr_list_people`), plus upcoming starters (`hr_list_new_hires`) and leavers (`hr_list_leavers`). Look each one up in the IdP (`identity_find_user`) and compare department, title, manager and status. Check that every department has a group mapping and every manager is in HR.
3. Report each finding as one line: HR key, what's wrong, the cause, the fix, who does it.
   - Starter within `create_days_before_start` with no account: sync not running or a required HR field missing.
   - Leaver past their last day still active: hand to `onboarding-coordinator` on their offboarding ticket, and tell `security-engineer` if it's a pattern.
   - Department, title or manager differ: check HR first. HR wrong: ask HR to fix it in HR. HR right: a mapping or sync problem, so propose the fix.
   - Department with no group mapping: propose the mapping (`<co>-dept-<team>` naming).
4. Changes from the findings go into one change request.

## Proposing a change (`servicedesk_change_request`)
Every change to the HR platform, IdP, provisioning app, mapping or schedule. Include:
- What changes, in which system, and which fields or groups it touches.
- The test: one test person in HR first, confirm the IdP result, then turn it on for everyone.
- The rollback: how to turn it off and what happens to accounts it already made.
- For turning on automatic create or disable: call it out on its own line. It's a bigger change than a mapping fix.

After approval, record what changed in `config/hr-idp-sync.json` (through the ticket, for a person to commit) and document it with `servicedesk_document_fix`.
