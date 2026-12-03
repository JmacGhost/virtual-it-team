---
name: sso-app-setup
description: How to set up single sign-on (SAML 2.0 or OIDC) for an app in Okta or Microsoft Entra from the vendor's admin guide, test first (a <co>-<app>-test copy behind a test user) and released only after the test passes and senior IT approves, with the app and group naming rules. Use when someone asks to add SSO, SAML or OIDC for an app.
---

# SSO app setup

## The order: test first, then senior IT
1. `sso_stage_app` creates only the hidden test copy and a test user.
2. The requester signs in with the test user and replies "test passed".
3. The release goes to senior IT as a change request.
4. Once they approve, `sso_release` renames the app, assigns its real groups and disables the test user.

## Names (the default template; each company sets `<co>` = VIT_NAME_PREFIX and can change the patterns in config/naming.json, so always take names from `naming_rules`)
| What | Name | Example |
|---|---|---|
| App | `<co>-<app>` | `acme-salesforce` |
| Test copy | `<co>-<app>-test` | `acme-salesforce-test` |
| App groups | `<co>-app-<app>-users`, `<co>-app-<app>-admins` | `acme-app-salesforce-users` |
| Test group | `<co>-app-<app>-test-users` | `acme-app-salesforce-test-users` |
| Test user | `<co>-<app>-test@<domain>` | `acme-salesforce-test@acme.com` |
| Department | `<co>-dept-<team>` | `acme-dept-finance` |
| Everyone | `<co>-all-staff` | `acme-all-staff` |

Hyphens, not dots: every identity provider accepts them and they never clash with email-style addresses. Ending a group with its role shows at a glance who is an admin. `naming_rules` gives the names for an app; `naming_check` checks any name; `naming_audit` lists existing names that break the rules (renames go to senior IT as one change request).

## Reading the admin guide
Find these, quoting the guide's exact values (they are case- and slash-sensitive):
- **Protocol.** SAML 2.0 if the guide talks about ACS URL, Entity ID / Audience, metadata XML or X.509 certificate. OIDC/OAuth if it talks about redirect/callback URI, client ID and secret, issuer or discovery URL. If it offers both, prefer SAML for SaaS admin consoles and OIDC for modern apps that list it first.
- **SAML:** ACS (Assertion Consumer Service / Reply / Single sign-on) URL; Entity ID (Audience URI / Identifier / SP Entity ID); NameID format (usually email address); attributes the app needs (often email, firstName, lastName, sometimes groups or role). Map them to `user.email`, `user.firstName`, `user.lastName` (Okta expressions). Placeholders like `<your-subdomain>` must be filled from the ticket or asked for, never guessed.
- **OIDC:** redirect URI(s), sign-out redirect, initiate-login URL.
- **Provisioning (SCIM):** note it on the ticket as a later step; this flow sets up sign-in only.
- **Gallery/OIN app:** if the guide says to use the Okta Integration Network or Entra gallery app (often needed for SCIM), say so on the ticket; still stage a custom app only if the guide's manual SAML/OIDC steps work.

## What `sso_stage_app` does
- Creates the test copy `<co>-<app>-test`, **hidden** and assigned **only** to `<co>-app-<app>-test-users`.
- Creates `<co>-<app>-test@<domain>` in that group. Okta emails the activation link to the requester; Entra gets a temporary password saved on the IT machine (`npm run sso-secret <app>`).
- Opens a project ticket: read the guide, app created, enter IdP details in the app, test user, test sign-in, test passed, senior IT approves the release, release.
- Live changes need `VIT_ALLOW_SSO_SETUP=true`; otherwise it's simulated, or the person follows the checklist by hand.

## Testing (what the requester should check)
- Private browser window; sign in from the app (SP-initiated) and from the dashboard (IdP-initiated, if supported).
- Name and email are right; roles/groups map if used; sign-out works.
- A break-glass local admin can still get into the app without SSO until sign-off.
- Common errors: "Invalid audience" means the Entity ID is wrong; "ACS mismatch / reply URL" means the ACS URL is wrong; "NameID" errors mean the format or username is wrong; "signature invalid" means an old certificate (re-download metadata).

## Release
Only after the requester replies "test passed" on the original ticket AND senior IT approves the release change request (related to that ticket). `sso_release` renames the app `<co>-<app>`, assigns the real groups (they must follow the naming rules) and disables the test user (not deleted). Then: show the app on dashboards if wanted, enforce SSO in the app, and add the app to `config/requestable-access.json` so people can request it.

## Never
- Post client secrets, certificates' private keys or passwords in tickets or chat.
- Assign real users or groups before the test passed and senior IT approved.
- Raise the release with senior IT before the test has passed.
- Delete the test user or the app; disable or hand back to a person instead.
