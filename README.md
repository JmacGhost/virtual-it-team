# Virtual IT Team

A virtual IT department made of Claude Code agents. Each agent has a role, its own skills and its
own MCP connections. **Help Desk first**, for end users, **Microsoft 365 first**, or **Okta + Google Workspace**.

**📘 New here? Read [GUIDE.md](GUIDE.md)**: how it works, setting it up step by step in Settings, adding roles and access, and automating it from day one.

**[▶ Try the live 3D office demo](https://claude.ai/artifact/QpPGoMsyu4jskQaDPCv1bG)** (view-only, runs in your browser, nothing to install)

![The 3D office: every department, the IT team at their desks, live feed and team status](docs/screenshots/office-overview.jpg)

| | |
|---|---|
| ![Ticket board, live from the service desk](docs/screenshots/ticket-board.jpg) | ![Onboarding demo: new starters arrive and the Onboarding Coordinator runs the steps](docs/screenshots/onboarding-agent-details.jpg) |
| **Ticket board**, live from the service desk: to do, in progress, done, with subtasks and human approvals | **Onboarding**: new starters arrive, each agent takes its step, click any agent to see what it's doing |
| ![All hands in the Town Hall](docs/screenshots/all-hands.jpg) | ![Laptop handover in the Meeting Pod](screenshots/laptop-handover.jpg) |
| **All hands** in the Town Hall: 32 colleagues and 12 IT agents | **Laptop handover**: first sign-in and MFA set-up in the Meeting Pod |

## What's in phase 1
| Piece | Where |
|---|---|
| Help Desk Lead and Help Desk Tech agents | `.claude/agents/` |
| Skills: triage, KB lookup, runbooks, escalation, user comms, KB authoring | `.claude/skills/` |
| Service desk MCP server (built-in ticket store, pluggable for your service desk app) | `mcp/servicedesk/` |
| Microsoft 365 connector (Outlook, Teams, Entra ID, SharePoint), **read-only** | `.mcp.json` |
| Live office page: desks, live statuses, ticket board, activity feed | `office/` |
| Hooks that send agent activity to the office | `hooks/`, `.claude/settings.json` |
| Starter KB articles | `kb/` |

## Setup (one command)
```bash
cd virtual-it-team
./setup.sh        # installs packages, agents, skills, MCP servers, demo data, runs the tests
npm start         # starts the office and the team together; open http://127.0.0.1:4317
```
The first time you open the office, the **setup wizard** (`/setup`) walks you through it, one step at a time:
the AI engine, your company and who approves changes, then Microsoft Entra, Jira and Slack (each optional,
each with a **Test** button). It ends with a restart, and you're live. Open it again any time from Settings.

`npm start` reads `.env` and keeps both parts running: the Restart button in Settings restarts them with your
new keys, and Ctrl+C stops everything. Everything runs in simulation until you add your connections
(`SETUP-CONNECTIONS.md` has the details; the list of what each role connects to is in `CONNECTIONS-BY-ROLE.md`).

To talk to the team from a terminal instead, in the same folder: `set -a; . ./.env; set +a; claude`

Try: *"sam@contoso.com says Outlook keeps saying Working offline"*.

## The team: models and effort
| Agent | Model | Effort | Does |
|---|---|---|---|
| help-desk-triage | Haiku | low | First look at every new ticket: answers how-tos from the KB, routes the rest to the right agent |
| help-desk-lead | Sonnet | medium | Supervises the desk: every 30 minutes checks tickets that changed or waited too long (no run if there are none), and every open ticket once a day. Right owner, nothing stuck, escalates to a human. Also P1 and sensitive tickets |
| help-desk-tech | Sonnet | medium | Device, software and everyday issues |
| help-desk-access-manager | Sonnet | low | Requests for apps and groups: approval from the app's owner or the person's manager, then grants. Adds new apps: proposes the app with a named owner, senior IT approves, the owner tests a hidden copy (`<co>-<app>-test`, SAML/OIDC from the vendor's admin guide), senior IT approves the release, and the owner approves access from then on. Owns the app and group naming rules |
| onboarding-coordinator | Sonnet | low | Joiners and leavers, hands out steps |
| people-tech | Sonnet | low | Keeps HR (HiBob, BambooHR, any HR platform) and the identity provider (Okta, Entra, Google) in sync: designs the connection and attribute mapping (`config/hr-idp-sync.json`), checks for drift (starters without accounts, leavers still active, wrong department or manager) and proposes fixes to senior IT. IdP read-only |
| it-asset-manager | Sonnet | low | Asset register (weekly review), joiners/movers/leavers equipment, broken or lost hardware, 3-year refresh |
| endpoint-engineer | Sonnet | low | Pure endpoint support, read-only. Weekly review of Intune and Jamf Pro (or a simulated fleet): unused configurations, devices not checking in, out-of-date settings and OS versions, Apple devices missing actively exploited fixes (MacAdmins SOFA). Reads the week's Microsoft, Apple, Jamf, Okta and MacAdmins updates. Opens one project ticket with a checklist for you |
| network-engineer | Sonnet | low | Sites, offices and Wi-Fi across UniFi, Meraki, Juniper Mist and Palo Alto (plus any vendor MCP server you add), read-only. Plans new-site Wi-Fi, refreshes and office moves as one project ticket with check-and-pass subtasks, works site-wide Wi-Fi issues, and checks every site weekly |
| security-analyst | Sonnet | low | Works every security alert (Datadog, Splunk, CrowdStrike, Jamf Protect, Defender or any webhook): enriches it, decides true/false positive, opens an incident checklist or writes the rule tuning. Read-only |
| security-engineer | Sonnet | low | Weekly security posture review of the corporate estate (identity, endpoints, network, email, logging) and known-exploited vulnerabilities in your stack, as project checklists with owners. Read-only |
| head-of-security | Sonnet | low | Weekly threat briefing from CISA KEV, NCSC, CISA and security news; owns escalated incidents and the security queue; posts urgent items to Slack/Teams. Read-only |
| incident-manager | Sonnet | medium | Runs major incidents (P1 outages): declares one parent ticket and links every report, hands the fix to the right specialist, puts a human in charge, posts status updates every 30 minutes to tickets and Slack/Teams, and publishes a blameless post-incident review. Coordinates only; changes go to senior IT |

Change these in `claude-config/dot-claude/agents/*.md` (`model:` and `effort:`), then run
`npm run install-config`.

## Hands-free mode (ticket listener)
```bash
set -a; . ./.env; set +a; npm run listen
```
Checks for new tickets every 60 seconds (local store or Jira) and starts Help Desk Triage on each
one. New HR joiners and leavers start the Onboarding Coordinator straight away, and it checks back every
15 minutes while any of their steps are outstanding (no joiners or leavers in progress, no run). It
hands out steps that can run at the same time together (for example Firstbase and Microsoft 365
groups). Up to 3 jobs run at once, and a job still going after 60 minutes is stopped (`VIT_JOB_TIMEOUT_MIN`).
To cap what one job can spend, set `VIT_JOB_MAX_USD` (Claude only). Try it safely first: `node scripts/ticket-listener.mjs --once --dry-run`.

## Agents work together: handoffs and the team brain
Agents hand parts of a ticket to each other (`servicedesk_handoff`), in any direction. Example: the Security
Analyst confirms a phishing click, raises the password reset as a change for senior IT, and hands the user side
to the Help Desk Tech, who keeps the user updated and helps them back in. The listener wakes whoever was handed
work, and wakes the giver again when it's done. A ticket can't be closed while any handoff is open.

Every agent also shares one **team brain**: they recall what the team knows before starting
(`servicedesk_brain_recall`) and add lessons after (`servicedesk_brain_learn`, saved in `kb/brain/`). Review what
they've learned and grow the skills:
```bash
npm run brain                                   # list lessons, most used first
npm run brain -- promote <id> --by "Your name"   # add it to that skill's "Learned on the job"
npm run brain -- retire <id> --why "out of date"  # kept, but agents no longer see it
```
Then `npm run install-config` to give the updated skill to the agents.

## Talking with users: replies, chat and webhooks
Tickets are conversations. When an agent needs something it posts a public comment and sets the ticket to
*waiting on user*. When the user answers, the listener wakes the agent who owns the ticket, which carries on
until the user confirms it's fixed. Several tickets are worked at the same time (`VIT_LISTEN_MAX_PARALLEL`),
but never two jobs on the same ticket.

`npm run listen` also starts the chat and webhook gateway on port 4318:
- **Test chat page:** http://127.0.0.1:4318. Type as a user, and the agents' replies appear there.
- **Workflow demos in the office's IT Help test chat:** press **🧾 IT request**, **🏗️ IT project** or **🛠️ Something's broken** to watch one `[Demo]` ticket go from logged to closed by itself. No agent runs and nothing leaves the service desk (with `VIT_JIRA_DEMO=true` it's also copied to Jira). To see the real agents work, type your own message. **⏹ Stop demos** at the top stops a demo that is playing and keeps demos off on every device, for live testing. A Workflow panel follows the ticket live: its stages (logged, triaged, approval, work, resolved, closed), the owner, handoffs to other agents, any project they open with its steps, change requests waiting for senior IT, and the agents' latest notes.
- **Senior IT in the test chat:** press **📋 Senior IT task** (or type `Senior IT` in the "as" box) to talk as senior IT. A new message is a task for the team: the Help Desk Lead splits it into handoffs and reports back to you in the chat. As Senior IT the Workflow panel also lists every change request waiting for you, with **Approve** and **Reject** buttons (or type `approve HD-1042` / `reject HD-1042 because ...`). Set `SENIOR_IT_EMAIL` to your real senior IT people.
- **Ask the IT team (no ticket):** in the test chat, switch to **❓ Ask the IT team** and ask how IT works, for example "Are all C-level requests P1?". The Help Desk Lead answers from the team's own rules (CLAUDE.md, ITIL.md, agents, skills, config, KB, the team brain) with reading tools only, and says which file the rule comes from. No ticket is created; questions are kept in `data/chat/questions.json`. Needs `npm run listen`.
- **Incoming webhook:** any tool can `POST /webhook/inbound` with `{"from": "user@company.com", "text": "..."}`
  and the header `x-vit-secret: <WEBHOOK_SECRET>`. A new conversation opens a ticket; a follow-up joins it.
  Add `"ticket_id"` to reply to a specific ticket, or start the text with `new:` to force a new one.
- **Outgoing webhooks:** every new ticket and team reply is posted to each URL in `OUTGOING_WEBHOOKS`
  (a Slack incoming webhook, a Teams Workflows HTTP trigger, or any tool as plain JSON).
- **Slack two-way chat:** set `SLACK_BOT_TOKEN` and `SLACK_APP_TOKEN` and users can DM your Slack app.
  It uses Socket Mode, so no public URL is needed.

**Access requests:** the Access Manager asks the requester's manager (from HR) on the chat page, Slack DM or your
outgoing webhook. The manager replies "approve" or "reject"; access is only granted after the manager's own approval.

Webhooks are one-way on their own: an outgoing Slack webhook posts to one channel and can't hear replies.
For a real back-and-forth, use the Slack app, or a pair of Teams Workflows (see `SETUP-CONNECTIONS.md`).

## Naming apps and groups
The Help Desk Access Manager keeps every app and group in Okta, Entra ID and Google to one pattern. The patterns
below are a **starting template** with `acme` as the example: each company sets its own short name with
`VIT_NAME_PREFIX` in `.env` (or `npm run connect`), and can change any pattern in `config/naming.json` (for example
dots instead of hyphens, or `members`/`owners` instead of `users`/`admins`). The agents, the checks and the audit all
follow whatever is set there.

| What | Name | Example |
|---|---|---|
| App | `<co>-<app>` (test copy `<co>-<app>-test`) | `acme-salesforce` |
| App groups | `<co>-app-<app>-users`, `<co>-app-<app>-admins` | `acme-app-salesforce-admins` |
| Department groups | `<co>-dept-<team>` | `acme-dept-finance` |
| Everyone | `<co>-all-staff` | `acme-all-staff` |

New SSO apps go **test first**: the agent sets up the hidden `-test` copy with a test user, you sign in and reply
"test passed", and only then does the release go to senior IT as a change request. Once they approve, the app is
renamed `<co>-<app>` and given to its groups. The agent flags any existing names that don't match (`naming_audit`)
and puts the renames to senior IT; it never renames anything itself.

## Access levels: Lead, Editor, Viewer

Not every agent needs full access to every connection. Each vendor MCP server in
`config/extra-mcp-servers.json` can give each agent a level:

| Level | Gets | Example on Jira |
|---|---|---|
| **Lead** | every tool listed for the server | Help Desk Lead creates issues and links |
| **Editor** | read tools plus updates | Help Desk Tech comments, edits fields, moves status |
| **Viewer** | read and search only | Security Analyst watches tickets |

```json
"atlassian": {
  "access": { "help-desk-lead": "lead", "help-desk-tech": "editor", "security-analyst": "viewer" },
  "tools": { "viewer": ["getJiraIssue", "searchJiraIssuesUsingJql"], "editor": ["addCommentToJiraIssue", "transitionJiraIssue"], "lead": ["createJiraIssue"] }
}
```

Each level adds to the one below it, and an agent not in `access` gets nothing from that server. The
installer and the ticket listener give every agent only the tools for its own level.

| Task | Command |
|---|---|
| See everyone's level | `npm run access` (`-- --all` includes servers that are off) |
| Change one | `npm run access -- set atlassian help-desk-tech viewer` (`viewer`, `editor`, `lead` or `none`) |
| Apply it | `npm run install-config`, or restart the team |

Servers that still use `agents` + `allow` keep working: every listed agent is a Viewer. The first
`npm run access -- set` on such a server moves it over to levels. For real enforcement, give a Lead
connection its own, stronger service account and keep the shared one read-only where the vendor allows it.

## Any AI: Claude, OpenRouter, ChatGPT, Gemini, Kimi, DeepSeek or Azure OpenAI

The agents run on Claude Code by default. To run them on another AI, pick it in Settings > AI engine
(key, searchable model list and **Test connection**; it applies to the next job, no restart), or set these in `.env`:

| Provider | `VIT_AI_PROVIDER` | Also set |
|---|---|---|
| Claude (default) | `claude` | `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` |
| OpenRouter (one key; Claude, Gemini, Kimi, DeepSeek, GPT… as `provider/model`) | `openrouter` | `VIT_AI_API_KEY`, `VIT_AI_MODEL` |
| ChatGPT / OpenAI API | `openai` | `VIT_AI_API_KEY`, `VIT_AI_MODEL` |
| Google Gemini | `gemini` | `VIT_AI_API_KEY`, `VIT_AI_MODEL` |
| Kimi (Moonshot) | `kimi` | `VIT_AI_API_KEY`, `VIT_AI_MODEL` (China accounts: `VIT_AI_BASE_URL=https://api.moonshot.cn/v1`) |
| DeepSeek | `deepseek` | `VIT_AI_API_KEY`, `VIT_AI_MODEL` |
| Azure OpenAI (most Microsoft / Copilot enterprise setups) | `azure-openai` | `VIT_AI_API_KEY`, `VIT_AI_MODEL` (deployment), `VIT_AI_BASE_URL` |
| Your own server (Ollama, LM Studio, vLLM, a company gateway) | `openai-compatible` | `VIT_AI_MODEL`, `VIT_AI_BASE_URL` |

`VIT_AI_MODEL_FAST` sets a cheaper model for the triage agent. Any other provider runs each agent
through `scripts/agent-runner.mjs`, which gives the model the same instructions, team rules, skills,
MCP tools, access levels and hand-offs, read-only file tools that can't open `.env`, and the same
activity in the office. ChatGPT Plus or Gemini app subscriptions can't be used: you need an API key.

The agents were written and tested on Claude. Other models run them, but test a few tickets on yours
before trusting it with real work, especially long multi-step ones.

## Microsoft 365 or Okta + Google
Set `VIT_IDENTITY_PROVIDER` in `.env`, then run `npm run install-config`:
- `microsoft` (default): Entra ID for accounts and groups, Intune for devices, Outlook for email.
- `okta`: Okta for accounts, groups and sign-in, Google Workspace for email (Gmail), Google sign-out and
  phones/tablets. The Endpoint Engineer reads Jamf Pro and/or Intune (read-only) for device configuration.

The agents use the same `identity_*` tools either way, so nothing else changes. Both run in simulation until
their keys are set. Groups are mapped in `config/m365-group-mapping.json` or `config/okta-group-mapping.json`.

## Sharing it with someone else
```bash
npm run package   # builds dist/virtual-it-team-<version>.zip without your .env or data
```
They unzip it, run `./setup.sh`, fill in `.env` with their own connections, and run.

## 3D office (built in, free)
`npm run office` now opens a **3D office** at http://localhost:4317. It's built with three.js, furniture from the
**Kenney Furniture Kit** and characters from **Kenney Mini Characters** (both CC0, free for any use; licences in
`office/public/models/`). Each IT department works at a bank of four desks (two facing two), with free seats for the next hire. Agents walk, sit at their desks while
working, go to the meeting room for meetings, and show a coloured status ring and speech bubble with what they're doing.
It also has a ticket board with onboarding subtasks, a live feed, day/night, and a camera tour. The old flat view is at `/2d`.
The team floor has 20 colleagues (from `data/hr/people.json`) who work, print, get water and visit the lounge and kitchen.
At the front is the **Town Hall**, a theatre with a stage, screen and tiered benches. Press **📣 All hands** and everyone
walks over and sits down, the Source of Truth presents slides built from live ticket and project numbers, then everyone goes back to work.
Visitors come and go through the **revolving door** in the middle of the glass front. **🧹 Clear bubbles** wipes the
speech bubbles over everyone's heads before a new test; anything new after that still shows.

## 3D office (Agent Office plugin)
The team also works with the open-source **Agent Office 3D** plugin (MIT, github.com/GENERAL009/Agent-Office),
the same kind of 3D office shown in Bekhruz AI's video. Each agent in `.claude/agents/` gets a desk, and the
plugin's own Claude Code hooks animate them while they work. The team list is in `.agent-office.json`.
```bash
claude plugin marketplace add GENERAL009/Agent-Office
claude plugin install agent-office@agent-office
```
Then in `claude`, in this folder: `/agent-office:office`. That opens the **free** 3D office, which is drawn in code.
For the **premium** furnished office with animated people, buy the Synty POLYGON Office pack, install Blender,
and run `/agent-office:premium <pack folder>`. See the plugin's PREMIUM.md for the steps.
The built-in 2D office (`npm run office`) keeps working alongside it and shows the ticket board.

## Joiners and leavers (virtual company, fully simulated)
Out of the box this is a **virtual company**: a fake HR source of truth, simulated Firstbase and simulated
Microsoft 365. You can just tell it about people and watch the whole workflow run. When someone else sets this
up for real, they plug in their own HR system, Jira, Firstbase and Microsoft 365 keys, and the same agents and
workflows run live.

**Try it:**
```bash
npm run reset-demo      # fresh virtual company: Alex (starting soon) and Jordan (current employee)
npm run office          # terminal 1, then open http://localhost:4317
claude                  # terminal 2, in this folder
```
Then just say things like:
- *"We've got a new starter on Monday: Sam Patel, joining Sales as an Account Executive."*
- *"Jordan Blake is leaving this Friday."*
- *"Run the onboarding and offboarding workflows."*

The Onboarding Coordinator records it in HR (the way HR would), opens the ticket with its subtasks, and hands
each step to the right agent until it's marked **COMPLETE**. Watch the desks, feed and ticket board in the office.
Emails are written to `data/outbox/` so you can read them. `npm run workflows` does one run without chatting.

**Onboarding (7 subtasks):** verify HR record → register in Firstbase with an equipment package → email "choose
your device" → confirm the order → email shipping date and tracking → add to Microsoft 365 groups → final check,
welcome email, **COMPLETE**.

**Offboarding (6 subtasks):** verify leaver in HR → **at the same time:** (a) lock everything (block sign-in, sign out
everywhere, remove groups and shared data, lock managed devices) and (b) start the Firstbase return and email the
leaver that Firstbase will contact them to book a pickup date → pickup date booked → equipment returned → tell the
manager, **COMPLETE**. Press **▶ Offboarding demo** in the 3D office to watch it.

Steps can't be skipped or done out of order. In simulation, Firstbase moves one stage each time it's checked
(device picked → shipped; return kit sent → delivered → sent back → returned), so a run looks like the real
thing played over a few days. Edit the steps in `config/workflows/`.

## Going live (for someone deploying it)
Copy `.env.example` to `.env`, fill it in, and load it with `set -a; . ./.env; set +a` before running `claude`.
- **Jira:** `SERVICEDESK_BACKEND=jira`, plus the site URL, email, API token and project key. Each workflow becomes a Jira Task with Subtasks.
- **Firstbase:** `FIRSTBASE_API_KEY`. Then put real package ids in `config/firstbase-packages.json`.
- **Microsoft 365:** an Entra app registration with User.Read.All, GroupMember.ReadWrite.All and Mail.Send (plus User.ReadWrite.All and DeviceManagementManagedDevices.PrivilegedOperations.All if agents may lock leavers and their devices), and `M365_MODE=live`. Put real group ids in `config/m365-group-mapping.json`. Account disabling stays with a human unless `M365_ALLOW_ACCOUNT_DISABLE=true`.
- **HR source of truth:** add an adapter in `mcp/integrations/lib.mjs` (`createHr`) for their HR system. The agents don't change.
- Schedule `scripts/run-workflows.sh` every 15 minutes (cron or launchd) so waiting steps get re-checked automatically.

## Hosting it on a server (AWS VM or Docker)
Run the whole team on one small VM so it works without your laptop: `docker compose up -d --build` gives you the office over HTTPS with a login, and the webhook URL for Slack, Teams or n8n. Step by step for AWS EC2 (plus a no-Docker option) in [HOSTING.md](HOSTING.md).

## Public demo of the office (view-only)
`npm run public-demo` builds `dist/public-demo/`: the 3D office with the made-up demo company only, no chat and nothing that starts agents. Visitors can play the onboarding and offboarding demos, run an all hands and look at the ticket board, all in their own browser. Put the folder on any static host (S3, GitHub Pages, Netlify). Add `--pack --cdn` for hosts that only serve web files, such as a Claude page.

## Safety
- **ITIL (Version 5).** Every agent owns named ITIL practices and lifecycle stages, every ticket carries an ITIL record type, and the Incident Manager runs weekly problem management. Senior IT is the change authority. See [ITIL.md](ITIL.md).
- **Ask IT channel.** People can post in a shared Slack or Teams channel. Each new post becomes its own ticket, the conversation stays in its thread, and IT staff replies there are internal notes. See [chat/ASK-IT-CHANNEL.md](chat/ASK-IT-CHANNEL.md).
- **Every new fix is documented.** Before a ticket is resolved, the agent runs `servicedesk_document_fix` (skill `kb-authoring`). A fix that isn't already in the KB becomes a new article, published to the company's docs destination (`DOCS_PUBLISH_URL` and/or `DOCS_PUBLISH_EMAIL`), and the ticket gets the link. A known or recurring fix links its existing article. The service desk refuses to resolve a ticket without one, unless there was nothing to fix (`no_doc_reason`).
- **Every change goes to senior IT first.** When any agent finds that something needs changing (an account, MFA, a licence, a device, MDM, Wi-Fi, a firewall, SSO, a tenant or security setting, new software), it raises one change-request ticket assigned to senior IT (`CHANGE_APPROVER`) with approval needed, linked to the original ticket. Nothing changes until a person approves: `npm run approve-change -- --list`, then `npm run approve-change -- HD-1042 --by "Your name"` (add `--reject "why"` to say no). The agent that raised it is woken up to carry on or to tell the requester. Agents can't approve, reassign or close change requests.
- Microsoft 365, Okta and Google are read-only for agents, except adding/removing the groups in the mapping file and locking leavers (only when the allow-lock setting is on).
- Emails go out only from approved templates, to the address in the HR record.
- Password, MFA, licence, permission and device changes are flagged on the ticket as
  **Needs human approval**.
- Agents talk to users only through ticket comments. No deletes.

## Connecting your service desk app
See `mcp/servicedesk/backends/README.md`. Add an adapter, then set `SERVICEDESK_BACKEND`
in `.mcp.json`. The agents and skills don't change.

## Editing agents and skills
The source copies live in `claude-config/` and the installed copies in `.claude/` and `.mcp.json`. Edit `claude-config/`, then re-run the install script.

## Adding the next role
1. Add `claude-config/dot-claude/agents/<role>.md` (role prompt, tools, model).
2. Add skills under `claude-config/dot-claude/skills/`, then re-run the install script.
3. Set `"planned": false` (or remove `planned`) for it in `office/team.json`.
