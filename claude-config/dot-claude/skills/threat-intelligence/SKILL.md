---
name: threat-intelligence
description: How the Security Engineer reads the threat landscape (CISA KEV, NCSC, CISA advisories, vendor and news feeds), decides what's relevant to this company, writes the weekly threat briefing, and handles escalated incidents and notifications. Use for the weekly briefing and any escalated security ticket.
---

# Threat intelligence and security leadership

## Relevance test (keep an item only if one is true)
- It's a known-exploited vulnerability in something in `security_stack`.
- It's a technique used against companies like us: help-desk impersonation and MFA reset social engineering, MFA fatigue, session cookie theft, OAuth consent phishing, macOS/Windows infostealers, supply-chain compromise of a SaaS we use, ransomware via edge devices.
- It's a regulator or government warning (NCSC, CISA, ICO) aimed at our sector or region.
- It's a breach at a vendor we use (identity provider, password manager, MDM, EDR, SaaS).
Everything else goes in "seen but not relevant" in one line.

## The briefing (keep it short)
For each relevant item: what happened (one line), why it matters to us (one line), what we're doing (owner + ticket). Then "seen but not relevant". No more than a page.

## Escalated incidents
- Decide who must know: leadership for anything customer-facing or financial; DPO/legal when personal data may be involved (GDPR: report to the ICO within 72 hours of becoming aware, if it's a risk to people); the cyber insurer early (policies often require it).
- Make sure containment is assigned to a person and timed; nudge every hour on P1s.
- After closure: lessons learned in the KB, and follow-up tickets for control gaps.

## Notifications
Use `security_notify` for: critical alerts not yet picked up, confirmed incidents, actively exploited bugs in internet-facing systems we run. Say what, how bad, who owns it, and the ticket. No secrets or personal data beyond a name or device.
