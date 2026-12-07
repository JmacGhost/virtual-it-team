---
name: sso-app-setup
description: How a new app is added (named owner, senior IT approval, test, release, handover) and how to set up single sign-on (SAML 2.0 or OIDC) for an app in Okta or Microsoft Entra from the vendor's admin guide, test first (a <co>-<app>-test copy behind a test user) and released only after the test passes and senior IT approves, with the app and group naming rules. Use when someone asks for an app the company doesn't have, or to add SSO, SAML or OIDC for an app.
---

# SSO app setup

## The order
| Step | Who | Tool |
|---|---|---|
| 1. Propose the app with a named owner | Access Manager | `app_propose` |
| 2. Approve the app and the owner | **Senior IT** | change request |
| 3. Create the hidden test copy and a test user | Access Manager | `sso_stage_app` |
| 4. Sign in with the test user and reply "test passed" | **Owner**, on their own ticket | |
| 5. Ask for the release | Access Manager | `sso_request_release` |
| 6. Approve the release | **Senior IT** | change request |
| 7. Make it live, hand it over, put it on the request list, carry on with the requests that were waiting | Access Manager | `sso_release` |
| 8. Approve who gets access | **Owner** | `access_request_approval` |

Each tool refuses until the step before it is really done. An approval only counts for the app, owner and groups written on that change request.

**The company already uses the app and only needs a group?** `app_propose` with `setup: "group"`, senior IT approves, `app_create_group`. That's all: steps 3 to 7 are skipped and the owner approves access (step 8).

## Choosing the owner
The owner answers for the app: who uses it, whether it's still needed, and who gets access. Normally the head of the team that will use it. They must be active in HR and can't be the requester. When an owner asks for their own access, their manager approves it. When an owner leaves, nobody new gets access until senior IT approves a new owner (`app_request_owner_change`).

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
- **SAML:** ACS (Assertion Consumer Service / Reply / Single sign-on) URL; Entity ID (Audience URI / Identifier / SP Entity ID); NameID format (usually email address); attributes the app needs (often email, firstName, lastName, sometimes groups or role). Map them to `user.email`, `user.firstName`, `user.lastName` (Okta expressions). Placeholders like `<your-subdomain>` must be filled from the ticket or asked for, never guessed. In simulation (`integrations_sso_mode`) you can use the guide's value with the placeholder still in it, and say so on the project; live setup refuses placeholders.
- **OIDC:** redirect URI(s), sign-out redirect, initiate-login URL.
- **Provisioning (SCIM):** note it on the ticket as a later step; this flow sets up sign-in only.
- **Gallery/OIN app:** if the guide says to use the Okta Integration Network or Entra gallery app (often needed for SCIM), say so on the ticket; still stage a custom app only if the guide's manual SAML/OIDC steps work.

## What `sso_stage_app` does
- Creates the test copy `<co>-<app>-test`, **hidden** and assigned **only** to `<co>-app-<app>-test-users`.
- Creates `<co>-<app>-test@<domain>` in that group. Okta emails the activation link to the owner; Entra gets a temporary password saved on the IT machine (`npm run sso-secret <app>`).
- Opens a project ticket: read the guide, app created, enter IdP details in the app, test user, test sign-in, test passed, senior IT approves the release, release.
- Live changes need `VIT_ALLOW_SSO_SETUP=true`; otherwise it's simulated, or the person follows the checklist by hand.

## Testing (what the owner should check)
- Private browser window; sign in from the app (SP-initiated) and from the dashboard (IdP-initiated, if supported).
- Name and email are right; roles/groups map if used; sign-out works.
- A break-glass local admin can still get into the app without SSO until sign-off.
- Common errors: "Invalid audience" means the Entity ID is wrong; "ACS mismatch / reply URL" means the ACS URL is wrong; "NameID" errors mean the format or username is wrong; "signature invalid" means an old certificate (re-download metadata).

## Release
Only after the owner replies "test passed" on their ticket AND senior IT approves the release. `sso_release` renames the app `<co>-<app>`, creates and assigns its group, disables the test user (not deleted), records the owner in the identity provider, and makes the app requestable with the owner as approver. A release adds nobody by itself. Then a person shows the app on dashboards if wanted and enforces SSO in the app.

Microsoft Entra: giving an app to a group needs Entra ID P1 or higher. An Entra app owner can also change the app's settings and add people in Entra directly; those changes are in Entra's audit log, not in the app register.

## Never
- Post client secrets, certificates' private keys or passwords in tickets or chat.
- Assign real users or groups before the test passed and senior IT approved.
- Raise the release with senior IT before the test has passed.
- Delete the test user or the app; disable or hand back to a person instead.
