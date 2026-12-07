---
title: SSO apps: test first, then senior IT approves the release
skill: sso-app-setup
tags: [sso, change, release]
learned_by: help-desk-access-manager
status: learned
uses: 1
updated: 2026-12-03
---
Stage only the hidden <co>-<app>-test copy with a test user. Senior IT approves the app and its owner first (app_propose). Wait for the owner to reply "test passed" on their ticket, then raise the release with sso_request_release. Senior IT's decision wakes you; only then run sso_release.

## Seen on
- 2026-12-03 help-desk-access-manager
