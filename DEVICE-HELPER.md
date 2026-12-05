# Device helper: safe fixes on a person's laptop

The device helper lets an agent fix common problems on a person's Mac or Windows PC, such as a corrupt Excel cache, without remote control. It can do only the fixes on an approved list, and it asks the person first every time.

## How it stays safe
- **Calls out only.** The helper checks in with the office about once a minute over HTTPS. Nothing listens on the laptop and no ports are opened.
- **Approved fixes only.** Each fix is a fixed script built into the helper. An agent sends only a fix's name, never a command, so there is no free command line even if an agent is tricked. The list is in `config/device-fixes.json`; switch fixes on or off under **Settings > Tools > Device fixes**.
- **The person says yes.** A pop-up shows what will run and why. No answer in 10 minutes counts as no.
- **Everything is on the ticket.** The request, the person's answer and the result (with output) are written as internal comments on the ticket. Jobs that nobody picks up or answers expire and say so.
- **Nothing is deleted.** Caches and add-ins are moved to a dated `VITHelper-backups` folder in the person's home folder.
- **No change request per fix.** Senior IT approves the list itself in Settings, and the person approves each run, so listed fixes don't wait for a change request. Anything else on a device still does.
- **Access levels.** The helper is the `devices` MCP server. Under **Settings > Access**: Viewer can list devices and fixes and check a job; Editor can also run a fix. Out of the box: Help Desk Tech, Help Desk Lead and Endpoint Engineer are Editors, Triage is a Viewer.

## The fixes
| Fix | Mac | Windows |
|---|---|---|
| Collect diagnostics (changes nothing) | ✓ | ✓ |
| Repair Office (quick repair) | | ✓ |
| Clear the Excel and Office file cache | ✓ | ✓ |
| Turn off Excel start-up add-ins | ✓ | ✓ |
| Open Excel ready to repair a file (Excel has no command to repair a file by itself, so the person picks it) | ✓ | ✓ |
| Reset OneDrive sync | ✓ | ✓ |
| Reset Microsoft Teams | ✓ | ✓ |

Restoring an older version of a OneDrive or SharePoint file is done from version history in Microsoft 365, not on the laptop.

## Set it up
1. Make an enrolment token (16+ random characters, e.g. `openssl rand -hex 24`) and save it as `VIT_DEVICE_ENROL_TOKEN` under **Settings > Keys** (or in `.env`). Set `VIT_PUBLIC_URL` to the office's https address if devices reach it under a different name.
2. Switch on the `devices` server under **Settings > Tools**, and check the levels under **Settings > Access**.
3. Push the installer with your MDM. Replace `it.example.com` with your office address.

**Mac (Jamf, or any MDM that runs a script as root):**
```sh
curl -fsSL https://it.example.com/device/install.sh | bash -s -- <enrolment token> <email domain, e.g. company.com>
```
If your MDM's script runner doesn't like a pipe, download first: `curl -fsSL https://it.example.com/device/install.sh -o /tmp/vit-install.sh && bash /tmp/vit-install.sh <token> <domain>`.

**Signed Mac app (recommended):** on a Mac with your "Developer ID Application" certificate, save a notarisation login once (`xcrun notarytool store-credentials vit-notary --apple-id <email> --team-id <TEAM ID>`), then run `sh device-helper/mac-app/build.sh <TEAM ID>`. It builds, signs and notarises "IT Support Helper.app" into `device-helper/dist/`. Put that file in the same place on the office server, and the Mac installer uses it automatically, so macOS shows "IT Support Helper" instead of "bash". Without it, the installer falls back to running the script directly.

Also upload `device-helper/mdm/macos-login-item.mobileconfig` (set its TeamIdentifier to your Team ID) as a configuration profile for the same Macs. Without it, macOS shows people a notice that "bash" can run in the background; with it, the helper is a managed login item, so there's no notice and it can't be switched off.

**Windows (Intune platform script or Win32 app, run as SYSTEM, 64-bit PowerShell):**
```powershell
$t='<enrolment token>'; $d='<email domain>'; iex ((iwr -UseBasicParsing 'https://it.example.com/device/install.ps1').Content)
```

Devices are listed under the person's work sign-in (on Windows, the account's UPN), checked again at every check-in, so a device follows the person if their sign-in changes. A Windows PC with only a local account has no work sign-in, so it uses the Windows user name plus the domain you gave the installer, and Windows cuts that name to 20 characters.

The helper runs as the signed-in person (a LaunchAgent on Mac, a scheduled task on Windows) and enrols itself the first time, so the device shows up for agents with `devices_list` under the person's email. On Windows, Office repair needs admin rights, so the installer adds one system task that runs only the Office quick repair, which the helper can start.

The enrolment token only lets a device join; it can't run anything. To stop new devices joining, change or clear it. To remove the helper: on Mac, delete `/Library/LaunchAgents/com.virtualitteam.helper.plist` and `/Library/Application Support/VITHelper`; on Windows, unregister the `VIT Helper` and `VIT Helper Office Repair` tasks and delete `C:\ProgramData\VITHelper`.

## A simpler first step
If you already have scripts in Intune or Jamf, you can let agents trigger those through Intune's or Jamf's own MCP server instead (add it under **Settings > Tools**, give the endpoint roles Editor under **Access**). Every run still goes to senior IT as a change request first. The device helper adds the person's yes, the fixed list and the ticket log on top.

## Adding a fix
Add it to `config/device-fixes.json` and to both `device-helper/vit-helper.sh` and `device-helper/vit-helper.ps1` (the `case` / `switch` blocks), then push the installer again. A fix the helper doesn't know fails safely and says so on the ticket.
