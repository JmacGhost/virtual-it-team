# Remote support: help desk agents connect to a person's computer, with their OK

When a person needs hands-on help (they ask for a remote session, or the help desk agent offers one), the agent requests a remote session on their computer. The person sees **"IT support wants to connect to your computer"** and clicks **Accept** or **Decline**. Once they accept, the agent is connected for up to 30 minutes: it can see their screen and run what it needs to fix the issue, then disconnects and notes on the ticket what it did.

## How it stays safe
- **The person says yes first, every time.** No answer in 10 minutes counts as no. A request that can't be shown (nobody signed in, screen locked) is logged as such, never as a yes.
- **The person can end it at any time.** An "IT support: connected" window with an **End session** button stays on screen for the whole session. Sessions also end on their own after 30 minutes.
- **As the person, not as admin.** The agent works with the signed-in person's own rights. Admin changes (MDM, security settings, installs that need admin) still go to senior IT as a change request.
- **Calls out only.** The helper checks in with the office over HTTPS (about once a minute, every few seconds during a session). Nothing listens on the computer and no ports are opened.
- **Everything is on the ticket.** The request, the person's answer, every command with its output, each screenshot, and who ended the session.
- **Access levels.** Agents use the `remote` MCP server. Under **Settings > Access**: Viewer can see computers and sessions; Editor can request a session and work in it. Out of the box: Help Desk Tech, Help Desk Lead and Infrastructure Engineer are Editors, Triage is a Viewer.

## What the agent can do in a session
| Tool | What it does |
|---|---|
| `remote_devices` | Find the person's computer by their email |
| `remote_request_session` | Ask to connect, for a ticket, with a one-line reason the person sees |
| `remote_session_status` | Waiting, connected (and until when), declined or ended |
| `remote_screenshot` | See the person's screen (Mac only for now: on Windows, antivirus blocks a script that captures the screen) |
| `remote_run` | Run a command as the person (zsh on Mac, PowerShell on Windows), up to 2 minutes each |
| `remote_end_session` | Disconnect, with a one-line summary for the ticket |

The help desk's `remote-support` skill says when to offer a session and how to work in one.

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
