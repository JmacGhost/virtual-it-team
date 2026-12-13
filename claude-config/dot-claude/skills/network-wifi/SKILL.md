---
name: network-wifi
description: How to plan and check Wi-Fi and networks for sites and offices (UniFi, Meraki, Juniper Mist, Palo Alto): design targets, security standards, what each review finding means, and how to write check-and-pass subtasks. Use for network projects, site-wide Wi-Fi issues and the weekly network review.
---

# Network and Wi-Fi for sites and offices

## Design targets (office Wi-Fi)
- Coverage: -67 dBm or better everywhere people work (voice/video grade); -70 dBm acceptable in corridors and storage.
- Capacity: plan about 25 to 30 active clients per AP for offices (2 to 3 devices per person); meeting rooms and open-plan areas need more APs, not more power.
- Channels: 5 GHz at 20 or 40 MHz in dense offices; 6 GHz (Wi-Fi 6E/7) needs line of sight and more APs; leave 2.4 GHz for IoT only.
- Roaming: 802.11r/k/v on staff SSIDs; minimum data rate 12 Mbps to stop sticky clients.
- No more than 3 or 4 SSIDs per site: staff, guest, IoT (and voice if needed). Every extra SSID costs airtime.
- PoE: Wi-Fi 6E/7 APs usually need PoE+ (802.3at) or PoE++; check the switch budget with 20% headroom.

## Security standard
- Staff Wi-Fi: WPA3-Enterprise or WPA2-Enterprise (802.1X) with certificates pushed by Intune or Jamf (the Infrastructure Engineer owns the Wi-Fi profiles). A shared password on staff Wi-Fi is a finding: leavers keep it.
- Guest Wi-Fi: its own VLAN, client isolation on, internet only, captive portal or a rotating password.
- IoT/printers: own VLAN, PSK is acceptable, no open networks. An open non-guest SSID is always a finding.
- WEP/WPA (TKIP) is broken: fix now.
- Gateways and firewalls on supported firmware; Palo Alto PAN-OS on a preferred release.

## Review findings and what they mean
- **Offline** AP: PoE port, cable, or the AP. A gateway or firewall offline at a site, or most APs offline: P1, escalate to the Help Desk Lead.
- **Firmware**: schedule out of hours, site by site, APs in batches; read the release notes first (Meraki/Mist/UniFi publish them).
- **Capacity**: an AP over the client baseline means move or add an AP, not turn up the power.
- **Visibility**: the connection can't read Wi-Fi settings; fix the API access so the next review can check security.

## Writing subtasks
Every subtask says what to do and what "checked and passed" means, in a way someone on site can test (a reading, a test result, a screenshot, a person confirming). Don't close a subtask without that evidence in a comment.

## Who does what
- Infrastructure Engineer (you): plans, checks, writes the checklist. Read-only.
- A person (IT admin or partner/installer): makes the changes, ticks the subtasks.
- Infrastructure Engineer: Wi-Fi profiles and certificates on laptops and phones.
- IT Asset Manager: ordering hardware and disposing of old APs.
