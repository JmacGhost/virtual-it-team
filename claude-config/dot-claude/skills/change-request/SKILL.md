---
name: change-request
description: Every change goes to senior IT first. Use whenever you (or a fix you're recommending) would change a system, an account or a configuration. Raises one change-request ticket for senior IT and waits for their decision.
---

# Change requests: senior IT looks first

No agent changes anything on its own judgement. When work needs a change, raise a **change request** with
`servicedesk_change_request`. It creates one ticket, assigned to senior IT with approval needed, and links it to
the ticket it came from. Nothing is changed until a senior IT person approves it (`npm run approve-change`, or in
the service desk). When they decide, the agent who raised it is woken up to carry on or to tell the requester no.

## What needs a change request
- Admin changes: password reset, MFA, licence, group or permission outside the normal access list, mailbox permission,
  account disable or delete outside the leaver workflow, device lock / wipe / retire.
- Configuration: Intune or Jamf profiles and policies, Wi-Fi, switches, firewall rules, VPN, DNS, SSO / IdP apps and
  settings (including staging a new SSO app), Microsoft 365 / Google tenant settings, security tools' policies.
- A new app, or a new access group for an app: hand it to `help-desk-access-manager`, who proposes it with an owner (`app_propose`)
  and creates it once approved. Don't raise it yourself with `servicedesk_change_request`, and don't tell people a human admin has to create it.
- New software, a new vendor or integration, a new MCP server, anything that costs money.
- Fixes from a review (endpoint, network, security posture, assets): one change request per project ticket, covering its checklist.

## What doesn't (already approved by the process)
- Reading and looking things up. Comments and replies on tickets. Knowledge base articles.
- Access from the requestable list once the app's owner or the person's manager has approved it (`access_grant`).
- The joiner and leaver workflow steps (role groups from the mapping file, the leaver lock when switched on).

## How
1. Fill in every field: what exactly changes and where, why, who and what is affected, risk (low / medium / high), and how to undo it.
   `related_ticket` is the ticket or project it came from. `requested_by` is your agent name.
2. Tell the requester on the original ticket (public comment): it's with senior IT for approval, and you'll come back when they decide.
3. Stop. Don't make the change, and don't say it's done. Never approve or reassign a change request, and never close it before senior IT decides: the tools refuse.
4. When you're woken with the decision: **approved** - do only what was approved, within your own rules (most agents are read-only,
   so usually a person makes the change and you confirm it on the ticket). **rejected** - tell the requester kindly and suggest another way.
5. **Close the change request too.** Once an approved change is done, resolve the change request with `servicedesk_update_ticket`:
   what was changed, and how you checked it worked. If it turned out not to be needed (already done, the request was cancelled),
   close it with the reason instead. A rejected change request is closed for you. Then carry on with the ticket it came from.

Never put passwords, keys or secrets in a change request.
