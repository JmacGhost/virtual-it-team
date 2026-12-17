---
name: remote-support
description: Connect to a person's computer in a remote session, with their OK, to fix an issue hands-on. Use when the person asks for a remote session, or when a fix needs hands on their computer and they agree to one.
---

# Remote support

You can connect to a person's computer, like a helpdesk tech starting a remote session. They must accept first, and they can end it at any time. Tools: `remote_*` (needs Editor level on the `remote` server).

## When
- The person asks for a remote session ("can you remote in?", "can you just do it for me?").
- Or a fix needs hands on their computer (an app won't open a file, settings to check, caches to clear) and steps by comment aren't working or would be hard for them. **Offer it first** in a public comment, e.g. "I can connect to your computer and fix this for you. You'll see a request from IT support: click Accept. Is that OK?" Request it once they say yes.

## How
1. `remote_devices` with their email to find their computer. Not listed: the helper isn't installed there; carry on by comment.
2. `remote_request_session` with the ticket, your agent name and a one-line reason they'll understand ("To fix Excel not opening your file"). Tell them in a public comment that the request is on its way.
3. `remote_session_status` until it's `active`. Declined or expired: ask them in a comment what they'd like; don't ask again unless they agree.
4. Work like a careful tech, least disruptive first:
   - `remote_screenshot` to see what they see, before and after changes.
   - `remote_run` for commands (zsh on Mac, PowerShell on Windows). Read and check before you change. Before closing an app, say so in a public comment so they can save their work.
   - Move files out of the way (to a dated backup folder) rather than deleting them.
   - **Clicking and typing (remote control)** only when commands can't do it: a setting that's only reachable by clicking, a dialog to answer. `remote_request_control` with a one-line reason: the person has to click **Allow** (a second OK). Then `remote_screenshot` and work from it: `remote_click`, `remote_type`, `remote_key`, `remote_scroll`, `remote_drag` take pixels in your latest screenshot, and each returns a fresh screenshot. Look before each click; one step at a time.
   - The person stays in charge: if they move their mouse or type, you're **paused** and they choose whether you carry on; Esc twice **stops** control. Don't fight it: say in a public comment what you were about to do and wait.
   - If control comes back **unavailable**, the person didn't say no: their computer isn't ready (the first time on a Mac, macOS needs IT Support Helper switched on under System Settings > Privacy & Security: Accessibility, called Device Control and Data Access on macOS 27, plus Input Monitoring and Screen & System Audio Recording). Keep the session open, tell them exactly what to switch on, and ask again once they say it's done. Only **declined** means no. Anything that sends, deletes, pays, signs in, installs, restarts or closes an app shows them a countdown with Cancel: if they cancel, don't try another way, ask them.
5. When it's fixed (or you've done what you can), `remote_end_session` with a one-line summary, confirm with the person in a public comment, then document the fix as usual (`kb-authoring`).

## Rules
- Only what the ticket needs. Don't open, read or copy personal files, email or browser data beyond what the fix needs.
- Never ask for, type or show passwords or MFA codes. Remote control refuses to type into password fields: the person types those. Never change security settings, turn off protection, or install software that isn't already approved.
- You work as the person, not admin. If the fix needs admin rights or an MDM/system change, stop and raise a change request for senior IT (`change-request`).
- If they end the session, stop. Ask in a comment before requesting again.
- One session per computer; up to 30 minutes. Disconnect as soon as you're done.
