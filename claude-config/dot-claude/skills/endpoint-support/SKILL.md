---
name: endpoint-support
description: Endpoint support know-how for Windows, macOS, iOS and iPadOS devices managed with Microsoft Intune, Jamf Pro (or Kandji), with Okta or Entra sign-in. How to judge a device or profile finding, what to do about it, and how to read the weekly vendor update feeds (Microsoft, Apple/SOFA, Jamf, Okta, MacAdmins). Use for the endpoint review and any device configuration or compliance question.
---

# Endpoint support

This is pure endpoint work: how devices are enrolled, configured, patched, encrypted and kept compliant. Accounts, app access and hardware swaps belong to other agents.

## Who manages what
- **Intune**: Windows (and sometimes Mac/mobile). Configuration profiles (prefer Settings catalog), compliance policies, Windows Update rings / feature update policies / Autopatch, BitLocker, Autopilot enrolment.
- **Jamf Pro** (or Kandji): Macs, iPhones, iPads. Configuration profiles scoped to smart/static groups, Declarative Device Management (DDM) software updates, FileVault, Platform SSO, Automated Device Enrolment via Apple Business Manager.
- **Okta / Entra**: sign-in on the device (Okta Device Access, Desktop MFA, Platform SSO; Entra join, Conditional Access needing a compliant device).
- One device should have **one** MDM. A Mac in both Intune and Jamf is a finding.

## Judging review findings
- **Not checking in**: 14+ days. Laptop with a user: contact them (lost, broken, on leave, left?). Shared/room PC: find it. Gone for good: retire in the MDM and tell the IT Asset Manager. A leaver's device still checking in is urgent.
- **Unused profile**: unscoped or reaching 0 devices. Fine to skip if the name says Test/Pilot/Template and it's recent. Otherwise retire it (after checking nobody needs it) so policy sprawl doesn't hide conflicts.
- **Errors/conflicts**: two profiles setting the same payload is the usual cause (for example two Wi-Fi or two FileVault payloads). Fix at the source, don't add a third.
- **Old profiles (1 year+)**: rebuild legacy templates in Settings catalog (Intune) or move to DDM / blueprints (Jamf, Kandji). Old Wi-Fi SSIDs, legacy VPN clients and kernel extensions are classic leftovers.
- **OS behind**: SOFA (MacAdmins) is the source of truth for Apple. Anything that fixes an **actively exploited** CVE is Security, P2: push it with a DDM deadline (Jamf/Kandji) or an Intune macOS/iOS update policy, deadline within 7 days. A major Apple no longer patches (no security release in 12 months) means upgrade or replace. Windows: the compliance minimum and the update ring should track the current supported release; Windows 10 is out of support.
- **Encryption off**: FileVault/BitLocker missing is Security, P2. Check the profile reaches the device and the recovery key is escrowed.
- **Certificates/tokens**: Apple MDM push certificate (renew with the same Apple ID, or every Apple device drops off), ADE/ABM token, VPP token, Jamf/Intune connector certificates. 30 days' warning.

## Reading the weekly update feeds (`endpoint_updates`)
Turn news into work only when it affects this fleet. For each item ask: does it touch a platform or tool we run, does it need a change from us, and is there a date?
- **Apple / SOFA**: new OS releases and actively exploited fixes. These usually already show up as patch findings per device; add a feed item only for something the review can't see (for example a new major that needs testing before you allow it, or a deprecated profile payload).
- **Microsoft (Intune, Windows IT Pro, Message Center)**: "Plan for change" posts, end of support, required Company Portal or macOS minimums, new Settings catalog options that replace old templates, Windows known issues. Message Center posts with "action needed by" dates are always worth an item.
- **Jamf**: Jamf Pro releases (new DDM options, deprecations, required Jamf Pro / macOS versions), Jamf Protect.
- **Okta**: Okta Device Access, Desktop MFA, Okta Verify changes, device assurance policies that require a minimum OS.
- **MacAdmins** (MacAdmins News, Der Flounder, Scripting OS X, Mr. Macintosh): early warnings: broken updates, changes to Platform SSO, FileVault, software update behaviour, beta notes.
- Skip marketing, webinars, case studies, and anything for platforms we don't run.
- Each item you keep becomes an `extra_items` entry: a short stable key (vendor + slug of the title), a one-line title, the detail with the link, and a concrete action ("Test macOS 27.2 on the pilot group, then raise the deadline").

## Fixing a person's laptop with the device helper (`devices_*`, when it's switched on)
For a problem on one person's device (Excel file won't open, OneDrive stuck, Teams broken):
1. `devices_list` with their email to find the device. `devices_fixes` shows what can run there.
2. Start with `collect-diagnostics` if you need facts. Then pick the smallest fix that fits.
3. Fixes on the approved list need no change request (senior IT approved the list, and the person says yes each time). Anything outside the list (MDM policies, scripts, installs) still does.
4. `devices_run_fix` with the ticket id, a one-line reason the person will understand, and your agent name. Tell the person in a public comment that a pop-up is coming and that they need to click Yes.
5. Check with `devices_job`. Declined or expired: ask the person what they'd like. Done: confirm with them it worked, then document the fix as usual.
Only the fixes on the list exist; one fix per device at a time.

## Hard rules
- Read-only. Never change, scope, retire or delete a profile or device, and never wipe, lock or push commands. All changes go on the project checklist for a person.
- No secrets (recovery keys, API credentials) in tickets.
