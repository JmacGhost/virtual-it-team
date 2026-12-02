---
name: sso-app-setup
description: How to set up single sign-on (SAML 2.0 or OIDC) for an app in Okta or Microsoft Entra from the vendor's admin guide, staged behind a test user and released only after the requester approves. Use when someone asks to add SSO, SAML or OIDC for an app.
---

# SSO app setup

## Reading the admin guide
Find these, quoting the guide's exact values (they are case- and slash-sensitive):
- **Protocol.** SAML 2.0 if the guide talks about ACS URL, Entity ID / Audience, metadata XML or X.509 certificate. OIDC/OAuth if it talks about redirect/callback URI, client ID and secret, issuer or discovery URL. If it offers both, prefer SAML for SaaS admin consoles and OIDC for modern apps that list it first.
- **SAML:** ACS (Assertion Consumer Service / Reply / Single sign-on) URL; Entity ID (Audience URI / Identifier / SP Entity ID); NameID format (usually email address); attributes the app needs (often email, firstName, lastName, sometimes groups or role). Map them to `user.email`, `user.firstName`, `user.lastName` (Okta expressions). Placeholders like `<your-subdomain>` must be filled from the ticket or asked for, never guessed.
- **OIDC:** redirect URI(s), sign-out redirect, initiate-login URL.
- **Provisioning (SCIM):** note it on the ticket as a later step; this flow sets up sign-in only.
- **Gallery/OIN app:** if the guide says to use the Okta Integration Network or Entra gallery app (often needed for SCIM), say so on the ticket; still stage a custom app only if the guide's manual SAML/OIDC steps work.

## What `sso_stage_app` does
- Creates the app **hidden** and assigned **only** to `SSO-Test-<App>`.
- Creates `sso-test-<app>@<domain>` in that group. Okta emails the activation link to the requester; Entra gets a temporary password saved on the IT machine (`npm run sso-secret <app>`).
- Opens a project ticket: read the guide, app created, enter IdP details in the app, test user, test sign-in, approve release, release.
- Live changes need `VIT_ALLOW_SSO_SETUP=true`; otherwise it's simulated, or the person follows the checklist by hand.

## Testing (what the requester should check)
- Private browser window; sign in from the app (SP-initiated) and from the dashboard (IdP-initiated, if supported).
- Name and email are right; roles/groups map if used; sign-out works.
- A break-glass local admin can still get into the app without SSO until sign-off.
- Common errors: "Invalid audience" means the Entity ID is wrong; "ACS mismatch / reply URL" means the ACS URL is wrong; "NameID" errors mean the format or username is wrong; "signature invalid" means an old certificate (re-download metadata).

## Release
Only after the requester replies "approve release" on the original ticket. `sso_release` assigns the real groups and disables the test user (not deleted). Then: show the app on dashboards if wanted, enforce SSO in the app, and add the app to `config/requestable-access.json` so people can request it.

## Never
- Post client secrets, certificates' private keys or passwords in tickets or chat.
- Assign real users or groups before the approval.
- Delete the test user or the app; disable or hand back to a person instead.
