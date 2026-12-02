---
name: troubleshooting-runbooks
description: Step-by-step Tier 1 playbooks for common Microsoft 365 end-user issues (sign-in/MFA, Outlook, Teams, OneDrive, printer, Wi-Fi/VPN, slow device, software). Use when no KB article fully fits.
---

# Tier 1 runbooks (Microsoft 365 first)

General rule: least disruptive step first, one or two steps per message, confirm the result before moving on. Anything marked **[ADMIN]** needs a human approval on the ticket. Don't do it yourself.

## Can't sign in / locked out / MFA
1. Confirm the exact error text or a screenshot, and which app and device.
2. Look up the user (`get-user`): does the account exist and is it enabled? Check the sign-in name.
3. Password expired or forgotten: point them to self-service password reset at https://aka.ms/sspr.
4. New phone or lost authenticator: **[ADMIN]** require MFA re-registration.
5. Account disabled or locked by policy: **[ADMIN]** escalate to the Lead.

## Outlook not syncing / missing mail
1. Check Outlook on the web (https://outlook.office.com). If mail is there, the issue is the desktop client.
2. Desktop: check the "Working offline" toggle, restart Outlook, check for updates.
3. Still broken: create a new Outlook profile (Windows) or remove and re-add the account (Mac).
4. Mail missing on the web too: check Junk, Focused/Other and Inbox rules. Use `list-mail-messages` to confirm delivery if permitted.
5. Shared mailbox missing: **[ADMIN]** check mailbox permissions.

## Teams problems (calls, audio, chat)
1. Sign out and back in, then fully quit and restart Teams.
2. Audio or video: check the device settings in Teams, and the OS privacy permissions for mic and camera.
3. Clear the Teams cache (new Teams: Settings > Apps > Microsoft Teams > Reset on Windows; on Mac, delete `~/Library/Group Containers/UBF8T346G9.com.microsoft.teams`).
4. Try the web version (https://teams.microsoft.com) to separate account issues from client issues.

## OneDrive / SharePoint sync
1. Check the OneDrive icon status and any error message.
2. Pause and resume sync, then restart OneDrive.
3. Check for files with invalid names or paths that are too long.
4. Access denied to a site or file: **[ADMIN]** confirm with the site owner and request access.

## Printer
1. Is it powered on, online and with no errors on its display? Can others print to it?
2. Remove and re-add the printer. Check the default printer.
3. Others can't print either: escalate (device/network).

## Wi-Fi / VPN
1. Others affected? If many, it's P1 and should be escalated to Network.
2. Forget and rejoin the network, restart the device.
3. VPN: confirm internet works without VPN, then reconnect, then reinstall the client.

## Slow device
1. Restart (ask when it last restarted).
2. Check disk space (>10% free) and pending updates.
3. Check startup apps and Task Manager / Activity Monitor for heavy processes.
4. Still slow: escalate to Desktop (Tier 2) with the specs and findings.

## Software install / licence
1. Is it on the approved software list? If yes, give the Company Portal / self-service install steps.
2. Needs a licence or isn't approved: **[ADMIN]** create an approval request on the ticket.
