---
name: security-alert-triage
description: How the Security Engineer works an alert from Datadog, Splunk, CrowdStrike, Jamf Protect, Microsoft Defender or any webhook - enrichment, true/false positive decisions, common alert types, when to escalate, and how to write tuning advice. Use for every security alert ticket.
---

# Security alert triage

## Severity to response time
- Critical (P1): act within 15 minutes, escalate to the Security Engineer, notify Slack/Teams.
- High (P2): within 1 hour.
- Medium (P3): same working day. Low/Info (P4): batch weekly, look for patterns.

## Enrich before deciding
- **User**: in HR? leaver or leaving? admin? usual country and working hours? any recent password/MFA change tickets?
- **Device**: managed (Intune/Jamf), encrypted, patched, EDR running, whose is it, which office?
- **History**: has this fired before for the same user/host (`security_alert_stats`, the ticket's "fired again" notes)?
- **Vendor context** (if a vendor MCP server is connected): process tree, parent process, hash reputation, related detections.

## Common alerts and how to judge them
- **Impossible travel / new country sign-in**: true positive if no travel and the session isn't a known VPN/cloud egress; check MFA method used. Benign if the user is travelling (ask) or it's a corporate VPN.
- **MFA fatigue / many push denials**: treat as true positive (someone has the password). Person must reset the password and revoke sessions.
- **Malware / infostealer on endpoint (CrowdStrike, Jamf Protect, Defender)**: true positive unless the file is a known admin tool used by IT. Containment = isolate device, reset the user's passwords, revoke sessions.
- **Suspicious PowerShell / osascript / LOLBins**: check parent process and whether IT/MDM scripts run it (Intune/Jamf scripts are common false positives).
- **Admin role granted / new API token / MFA removed**: confirm with a change ticket; no ticket = true positive.
- **Mass file download / sharing externally**: check if leaving; check destination.
- **Firewall / IDS hits from the internet**: usually benign scanning unless it hit a vulnerable, exposed service (check `security_kev`).

## Writing tuning advice (false positives)
Say exactly where and what: "In Datadog, rule X: exclude @usr.email:svc-backup@... and raise the threshold from 5 to 20 in 10 minutes." Never suggest turning a rule off entirely without a replacement.

## Escalate to the Security Engineer when
Anything critical; confirmed compromise of an account or device; personal or customer data involved; an executive or admin account; or you're not sure.
