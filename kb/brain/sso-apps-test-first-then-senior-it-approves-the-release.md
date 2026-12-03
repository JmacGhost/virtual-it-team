---
title: SSO apps: test first, then senior IT approves the release
skill: sso-app-setup
tags: [sso, change, release]
learned_by: help-desk-access-manager
status: learned
uses: 1
updated: 2026-12-03
---
Stage only the hidden <co>-<app>-test copy with a test user. Wait for the requester to reply "test passed" before raising anything with senior IT. Then raise one release change (rename to <co>-<app>, assign the groups, disable the test user). Senior IT's decision wakes you; only then run sso_release.

## Seen on
- 2026-12-03 help-desk-access-manager
