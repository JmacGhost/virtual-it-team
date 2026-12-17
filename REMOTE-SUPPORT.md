# Remote support: helpdesk agents connect to a person's computer, with their OK

When a person needs hands-on help (they ask for a remote session, or the helpdesk agent offers one), the agent requests a remote session on their computer. The person sees **"IT support wants to connect to your computer"** and clicks **Accept** or **Decline**. Once they accept, the agent is connected for up to 30 minutes: it can see their screen and run what it needs to fix the issue, then disconnects and notes on the ticket what it did.

## How it stays safe
- **The person says yes first, every time.** No answer in 10 minutes counts as no. A request that can't be shown (nobody signed in, screen locked) is logged as such, never as a yes.
- **The person can end it at any time.** An "IT support: connected" window with an **End session** button stays on screen for the whole session. Sessions also end on their own after 30 minutes.
- **As the person, not as admin.** The agent works with the signed-in person's own rights. Admin changes (MDM, security settings, installs that need admin) still go to senior IT as a change request.
- **Calls out only.** The helper checks in with the office over HTTPS (about once a minute, every few seconds during a session). Nothing listens on the computer and no ports are opened.
- **Everything is on the ticket.** The request, the person's answer, every command with its output, each screenshot, and who ended the session.
- **Access levels.** Agents use the `remote` MCP server. Under **Settings > Access**: Viewer can see computers and sessions; Editor can request a session and work in it. Out of the box: Helpdesk Tech, Helpdesk Lead and Endpoint Engineer are Editors, Triage is a Viewer.

## What the agent can do in a session
| Tool | What it does |
|---|---|
| `remote_devices` | Find the person's computer by their email |
| `remote_request_session` | Ask to connect, for a ticket, with a one-line reason the person sees |
| `remote_session_status` | Waiting, connected (and until when), declined or ended |
| `remote_screenshot` | See the person's screen (on Windows this needs the remote control add-on, below) |
| `remote_run` | Run a command as the person (zsh on Mac, PowerShell on Windows), up to 2 minutes each |
| `remote_request_control` | Ask to control the mouse and keyboard: a second OK, with a one-line reason |
| `remote_click`, `remote_type`, `remote_key`, `remote_scroll`, `remote_drag` | Once allowed: click, type, press keys, scroll and drag, at pixels in the latest screenshot; each returns a fresh screenshot |
| `remote_end_session` | Disconnect, with a one-line summary for the ticket |

The helpdesk's `remote-support` skill says when to offer a session and how to work in one.

## Remote control (clicking and typing)
Some fixes can't be done with commands: a setting that's only reachable by clicking, a dialog to answer. For those, the agent asks a second time: **"IT support wants to control your mouse and keyboard"**, with its reason, and the person clicks **Allow** or **Deny** (no answer in 2 minutes counts as Deny). The pointer moves on their screen as the agent works, like a person sitting next to them. A "remote control" window stays on screen to stop it.

- **Their input stops it.** If the person moves their mouse (more than a nudge), clicks or types, the agent is **paused** before its next action and nothing is done. A window asks them whether IT support can carry on. **Esc twice** stops remote control altogether.
- **Risky steps ask first.** A click on anything that sends, deletes, pays, signs in, installs, restarts or signs out, a shortcut that deletes, sends, closes or quits, or typed text with a line break: the person sees "IT support is about to …" with **Cancel**, and it goes ahead after 10 seconds if they don't cancel. A cancel is final for that step.
- **Never passwords.** It refuses to type into password fields: the person types those.
- **All on the ticket.** Every click (with what was clicked), every key and every typed text, each pause, cancel and countdown.
- As the person, like the rest of the session: it can't click into apps running as administrator, or on Windows' secure screens (UAC prompts).

It needs the **remote control add-on**, `vit-drive` (`device-helper/drive/`, ported from the open-source [Freefall](https://github.com/walidboulanouar/freefall) agent):
- **Mac (macOS 14 or newer):** it's inside the signed IT Support Helper app (`device-helper/mac-app/build.sh` builds it in). macOS asks the person once to allow **Accessibility** (on macOS 27: **Device Control and Data Access**), **Input Monitoring** and **Screen & System Audio Recording** for IT Support Helper, all under System Settings > Privacy & Security; with Jamf, a Privacy Preferences profile can allow Accessibility for `com.virtualitteam.helper` in advance (Input Monitoring can only be approved by the person). Without the signed app, remote control is off on Macs (otherwise macOS would put the permission on "bash", which every script could then use). For a test Mac, `sh device-helper/mac-app/build.sh test` builds a copy signed with a self-signed test certificate (made once, in its own keychain), so macOS keeps its permissions across test builds; apps signed with your Developer ID keep them across updates too. If a test Mac had an older copy signed another way, clear its old permissions first: `sudo tccutil reset All com.virtualitteam.helper`.
- **The first time on a Mac**, after the person clicks Allow, macOS asks them to switch on IT Support Helper under Privacy & Security: Accessibility (Device Control and Data Access on macOS 27), Input Monitoring, and Screen & System Audio Recording (it needs their Mac password). The helper waits 2 minutes for that. Screen Recording only takes effect once IT Support Helper restarts: the helper restarts itself within a minute when a session ends, or restart it with `launchctl kickstart -k gui/$(id -u)/com.virtualitteam.helper`. If it isn't done in time, the agent is told control is *unavailable* (not declined), keeps the session open, tells the person what to switch on, and asks again. Control never starts without Input Monitoring: without it the person's own mouse couldn't pause the agent.
- **Windows:** `vit-drive.exe` comes with each release (Release workflow) and the Windows installer fetches it. It also gives Windows remote sessions screenshots. Sign it with your own code-signing certificate (`signtool sign /fd sha256 /a vit-drive.exe` in `device-helper/dist/drive/` on the office server) so antivirus trusts it: a program that moves the mouse and watches the keyboard is the kind antivirus looks at closely. Helpers that were installed before this version pick it up when you run the installer again.

## One computer, by hand
Switch on the `remote` server under **Settings > Tools**. Further down, under **Remote support**, type the email of the person whose computer it is and press **Mac command** or **Windows command**. Copy the command and run it on that computer (Terminal, or PowerShell as administrator). The token is already in it; it works once, within an hour. The computer shows under that person a minute later.

## Many computers, with your MDM
1. Make an enrolment token (16+ random characters, e.g. `openssl rand -hex 24`) and save it as `VIT_DEVICE_ENROL_TOKEN` under **Settings > Keys**. Set `VIT_PUBLIC_URL` to the office's https address if computers reach it under a different name.
2. Switch on the `remote` server under **Settings > Tools**, and check the levels under **Settings > Access**.
3. Push the helper with your MDM. **Settings > Tools > Remote support** shows both lines with your office address filled in.

**Mac (Jamf, or any MDM that runs a script as root):**
```sh
curl -fsSL https://it.example.com/device/install.sh -o /tmp/vit-install.sh && bash /tmp/vit-install.sh <enrolment token> <email domain>
```
Also upload `device-helper/mdm/macos-login-item.mobileconfig` (Settings has a download link; set its TeamIdentifier to your Team ID) so the helper shows as "IT Support Helper" and can't be switched off. To let the agent see the screen, macOS needs **Screen Recording** allowed for IT Support Helper: the person is asked the first time (Jamf can let standard users approve it with a Privacy Preferences profile). The login item profile also turns off macOS 15's monthly "bypass the private window picker" alert on managed Macs.

**Signed Mac app (recommended):** on a Mac with your "Developer ID Application" certificate, save a notarisation login once (`xcrun notarytool store-credentials vit-notary --apple-id <email> --team-id <TEAM ID>`), then run `sh device-helper/mac-app/build.sh <TEAM ID>`. Put the resulting `device-helper/dist/IT-Support-Helper.zip` in the same place on the office server; the Mac installer uses it automatically. Without it, Macs run the helper script directly and macOS calls it "bash".

**Windows (Intune platform script or Win32 app, run as SYSTEM, 64-bit PowerShell):**
```powershell
$t='<enrolment token>'; $d='<email domain>'; iex ((iwr -UseBasicParsing 'https://it.example.com/device/install.ps1').Content)
```

Computers show up under **Settings > Tools > Remote support** a minute after install, listed under the person's work sign-in (on Windows, the account's UPN), checked again at every check-in. A Windows PC with only a local account uses the Windows user name plus the domain you gave the installer (Windows cuts that name to 20 characters).

The enrolment token only lets a computer join; it can't connect to anything. To stop new computers joining, change or clear it.

## Remove it
- **Mac:** `launchctl bootout gui/<uid> /Library/LaunchAgents/com.virtualitteam.helper.plist`, then delete that file and `/Library/Application Support/VITHelper`.
- **Windows:** `Unregister-ScheduledTask 'VIT Helper' -Confirm:$false`, then delete `C:\ProgramData\VITHelper`.
