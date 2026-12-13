---
name: security-engineering
description: Corporate IT security engineering - baseline controls for identity, endpoints, network, email, SaaS and logging, how to judge posture findings and known-exploited vulnerabilities, and how to write hardening checklists with owners. Use for the weekly posture review and security configuration questions.
---

# Security engineering for corporate IT

## Priorities (in this order)
1. **Identity**: phishing-resistant MFA (FIDO2/passkeys) for admins, MFA for all, no shared admin accounts, Conditional Access / Okta device assurance (managed + compliant device), short admin sessions, break-glass accounts monitored.
2. **Internet-facing**: VPN, firewalls and remote-access tools patched within CISA KEV due dates (faster if ransomware-linked); nothing exposed that doesn't need to be.
3. **Endpoints**: EDR on 100% of devices (EDR count = MDM count), disk encryption, OS within support and patched for actively exploited bugs, local admin removed, macOS Gatekeeper/XProtect and Windows ASR rules on.
4. **Email**: SPF/DKIM/DMARC enforced, external sender tagging, safe links/attachments.
5. **Logging**: identity, EDR, firewall, email and SaaS audit logs into Datadog/Splunk, 90+ days, with alerts routed to tickets and Slack/Teams.
6. **Network**: staff Wi-Fi on 802.1X, guest isolated, IoT on its own VLAN, admin interfaces not reachable from user networks.
7. **Recovery**: immutable/offline backups with tested restores.

## Writing checklist items
Each item: what's wrong, why it matters in one line, the action, who owns it (endpoint-engineer, network-engineer, help-desk-access-manager, it-admin, security-engineer), and what "checked and passed" means (evidence). Group by risk, not by tool.

## Known-exploited vulnerabilities (CISA KEV)
In our stack = always a project. Internet-facing or ransomware-linked = P1/P2 and tell the Security Engineer. Otherwise patch before the CISA due date through the owning team.

## Frameworks to reference when asked
CIS Controls v8 (IG1 for most small companies), Cyber Essentials (UK), NIST CSF 2.0, ISO 27001 Annex A.
