# Virtual IT Team: the complete guide

How the team works, how to set it up from a fresh download, and how to grow and automate it.
Everything here is done in the office's **⚙️ Settings** unless it says Terminal.

---

## 1. How it works (the five-minute version)

- **Agents are your IT staff.** Each is a Claude (or OpenAI, Gemini, Azure) agent with one job: Triage, Help Desk Tech, Access Manager, Onboarding Coordinator, Asset Manager, Endpoint, Network, Security, Incident Manager and the Help Desk Lead. You can add your own.
- **Everything is a ticket.** A request comes in (chat, Slack, Teams, email, a webhook, or a ticket in Jira), becomes a ticket, and **Help Desk Triage** sends it to the right agent.
- **Agents pass work to each other** with handoffs, and a ticket can't close while a handoff is open.
- **People stay in charge.** Any admin or configuration change becomes a **change request** for senior IT to approve. Agents never delete anything, and never put passwords or MFA codes anywhere.
- **The team learns.** Every fix is written up as a knowledge-base article, and lessons go into a shared **team brain** that every agent reads before it starts.
- **Tools come from you.** The team has its own built-in tools (service desk, HR and onboarding, identity, network and security checks). Everything else, like your MDM, firewall or SIEM, you add as an **MCP server** and choose who may use it.
- **The office** (http://your-server:4317) shows the team at work in 3D, with the ticket board and a chat.

```
 Request ─▶ Ticket ─▶ Triage ─▶ Agent ─▶ (handoffs) ─▶ Fix + KB article ─▶ Closed
                                   │
                                   └─▶ Change request ─▶ Senior IT approves ─▶ Agent carries on
```

---

## 2. First run (Terminal, once)

```bash
git clone https://github.com/JmacGhost/virtual-it-team && cd virtual-it-team
./setup.sh                 # installs packages, agents, skills and MCP servers, then runs the tests
npm run office             # the office and Settings: http://127.0.0.1:4317
npm run listen             # in a second Terminal: the team picks up tickets and runs on schedule
```

Settings opens without a login when you browse **from the same machine**. On a server, put it
behind a login first (`VIT_SETTINGS=on`; see `HOSTING.md`), or use the office's own Sign-in (step 9).

Running it in Docker instead: `docker compose up -d --build` (full guide in `HOSTING.md`).

A fresh copy starts **empty**: no example people, tickets or tools. To try it with the made-up
demo company, set `VIT_SEED_DEMO=true` in `.env` before the first start.

---

## 3. Settings, in order

The Settings menu is numbered in this order. Each number turns into a **green ✓** once that step
is set up. Chat, Roles and Team rules are optional (dashed circle until used).

### 1. AI engine
Pick who powers the agents. **OpenRouter** is the simplest: paste one OpenRouter key, then pick any model
from the searchable list (Claude, Gemini, Kimi, DeepSeek, GPT…), so switching AI is just a model change.
Or connect a provider directly: **Claude** (through Claude Code, signed in under Keys), **OpenAI**, **Gemini**,
**Kimi**, **DeepSeek**, **Azure OpenAI** or **OpenAI-compatible** (your own server). The key, base address and
model list follow the provider you pick. Optionally set a cheaper model for Triage. **Test connection** checks
the key and model before you save. One engine runs the whole team; a saved change applies to the next job, no restart.

### 2. Keys
- The page starts empty. **AI sign-in** is on the AI engine page (step 1).
- **AI sign-in (AI engine page):** one box, for the engine you picked.
  - Claude: choose **Claude subscription token** (run `claude setup-token` and paste it; it uses your Pro or Max plan)
    or **Anthropic API key** (pay per use, from console.anthropic.com). Use one, not both: if both are saved, the API key is used.
  - Other engines: their API key (you can also paste it on the AI engine page).
- **Quick add:** one click for Microsoft Entra, Intune, Jamf Pro, Azure, Jira Service Management, Okta, Firstbase, CrowdStrike, Microsoft Defender, Jamf Protect, Google Workspace apps, Google Cloud, Oomnitza and Freshdesk.
- **One panel per MCP server** you switch on or add (step 4), with a box for each key it needs. Your own server's keys are
  the names you list when you add it under Tools.

A saved key is never shown again: you only see **Set** or **Not set**, and can replace it.
Values live only in the server's `.env` file, never in tickets, logs or git.

### 3. Guard rails
- **Company:** your email domain, the name prefix for apps and groups (like `acme-`), and your identity provider (Microsoft 365, or Okta + Google).
- **Safety:** what agents may do on their own. Leave **Simulate connectors** on while you test: nothing real is changed. Switch it off when you're ready.
- **Approvals:** who approves change requests, the senior IT email, and who tests SSO apps that have no owner.
- **Schedule:** how often the reviews run (see section 5).

### 4. Tools
Add each system the team should reach with **Add your own MCP server**:
1. A short name and the product name.
2. The command that starts it (like `npx -y @vendor/mcp-server`) or its `https://` address.
3. Which roles get it.
4. The key it needs, if any. It's saved straight into Keys.

A new server gives its agents **no tools** until you choose them, so nothing can change by accident.
The list opens when you add the server (later: **Choose tools**). Tools that only read are suggested for
Viewer; give the ones that change things to Editor or Lead, or to nobody. Then set who can use it in Access. Switch a server off here to take its tools away from everyone at once.

### 5. Access
A table of **agents × your MCP servers**. Give each agent a level per server:

| Level | What it can do |
|---|---|
| **None** | Nothing on that server |
| **Viewer** | Read: get, list, search |
| **Editor** | Read and update |
| **Lead** | Every tool the server lists |

A change saves at once and applies from the agent's next run. Start everyone at Viewer and raise
only who needs it. Which tools belong to each level is set under
**Tools > Choose tools**.

### 6. Chat (optional)
Where people ask IT for help. No MCP server is needed: chat is built into the team.
- **Slack:** paste the bot token (`xoxb-…`) and the app-level token (`xapp-…`) of a Slack app with Socket Mode on, then the id of your IT channel, like **#ask-it** (starts with C). Each new post becomes a ticket, and the team answers in its thread. People can also message the app directly.
- **Microsoft Teams:** paste the address of the reply Workflow. Two small Teams Workflows carry posts in and answers out (steps in `chat/ASK-IT-CHANNEL.md`).
- **Webhooks: any other tool:** a ticketing system, chat app or monitoring tool posts to the incoming address with the secret, and outgoing addresses get every new ticket and reply. **Make a new secret** shows it once, so copy it then.
- **IT staff:** their posts don't open tickets, and their replies in a thread become internal notes.

Chat changes apply after a restart.

### 7. Roles (optional)
Each agent's one-line job, model, effort and instructions. **Add a custom role** to create a new
team member:
- **Short name** (like `facilities-coordinator`) and **Position** (its job title).
- **What it does** in one line. Triage and the Help Desk Lead read this to decide what work to send it.
- **Model and effort.** Haiku with low effort is cheap and fast. Sonnet with medium effort suits most jobs. Opus with high effort is for the hard ones.
- **Instructions:** its own playbook. Cover how it works a ticket, what it may and may not do, and when it asks a human.

A new role starts with only the service desk. Give it tools in **Access**. Custom roles can be removed; the standard ones can only be edited.

### 8. Team rules (optional)
The rules every agent reads before it starts (`CLAUDE.md`): how work flows, what needs senior IT,
and what an agent may never do. Edit with care. Every save keeps a copy of the old version.

### 9. Sign-in
How people sign in to the office:
1. Open **Local** and add a **senior IT** account first. This is your way back in.
2. Set **Office address** to the address people use (for example `https://itteam.yourcompany.com`).
3. Configure a provider: **Google, GitHub, Okta, Auth0, JumpCloud, Microsoft Entra** or **Other (OIDC)**.
   Give the provider the redirect address the card shows, then paste the client ID and secret.
4. **Roles from groups:** map your provider's groups to **Senior IT** (office and Settings), **IT** (office) or **User** (the Ask IT portal).
5. Turn **Ask everyone to sign in** on.

Settings won't let you lock yourself out. If you ever do get locked out, put `VIT_OFFICE_LOGIN=off` in `.env` and restart.

### 10. Restart
Some changes (the AI engine, keys, a few guard rails) apply after a restart. Press **Restart the
team** here or on the banner. Running work finishes first if you wait for the team to be idle.

---

### Apps and owners (not a setup step: look here any time)
Every app the team set up, its owner, each approval with who and when, who has access, and who is waiting. It's read-only.
A red number means something needs you: a new app or release to decide, or an app whose owner is leaving.

How a new app is added: someone asks for it, the Access Manager proposes it with an owner, **you approve**, the owner tests a hidden copy, **you approve the release**, and from then on the owner approves who gets access.

## 4. Day to day

| You want to… | Do this |
|---|---|
| Raise a ticket | Use the chat in the office, the Ask IT portal (`/portal`), Slack or Teams (Settings > Chat), email, or a webhook to `/webhook/inbound` |
| Approve a change | `npm run approve-change` in Terminal, or approve it in your service desk |
| See what happened | The office ticket board. Every Settings change is on the "Settings change log" ticket |
| Teach the team | Agents save lessons themselves. Promote a good one into a skill with `npm run brain -- promote <id>` |
| Move to Jira | Set `SERVICEDESK_BACKEND=jira` and the Jira keys. The agents don't change |

---

## 5. Automate it from the start

With `npm run listen` running (in Docker it always is), the team works on its own:

| What | How often | Setting (Guard rails > Schedule) |
|---|---|---|
| New tickets are triaged and routed | Every 60 seconds | Check for new work every (seconds) |
| User replies wake the ticket's owner | As they arrive | — |
| Joiners and leavers move along, step by step | Every 15 minutes, and at once for new HR records | Move workflows along every (minutes) |
| Help Desk Lead checks every open ticket (right owner, not stuck, human needed?) | Regularly | Help Desk Lead reviews the desk every (minutes) |
| Asset, endpoint, network and security reviews (read-only) | Your choice, 0 = off | Review every (hours) |
| Weekly threat briefing and posture review | Weekly | Security review every (hours) |
| Approved or rejected change requests wake the agent that raised them | As approved | — |
| Agents working at the same time | Up to 3 | Agents working at the same time |

**Bring requests in automatically:**
- **Slack or Teams:** set them up in Settings > Chat. Posts become tickets and answers go back to the thread.
- **Alerts** (Datadog, Splunk, CrowdStrike, Defender, Jamf Protect): send them to `/webhook/inbound` with your `WEBHOOK_SECRET`. The Security Engineer triages each one.
- **HR:** a new starter or leaver in the HR source of truth starts onboarding or offboarding on its own, as one ticket with ordered subtasks.

**Recommended rollout:**
1. Week 1: Simulate on, every server at Viewer. Send test tickets and read what the agents do.
2. Week 2: switch Simulate off for one system at a time. Keep change approvals on.
3. Then raise Access only where an agent clearly needs it, and add custom roles for work that keeps landing with the Help Desk Lead.

---

## 6. Grow the team

- **A new kind of work?** Add a custom role (step 7), then give it tools (step 5).
- **A new system?** Add its MCP server (step 4), then set the levels (step 5).
- **A new rule for everyone?** Add it to Team rules (step 8).
- **From a job description:** see `config/job-descriptions/README.md`.

## 7. Safety, in one list

- Agents can't approve, reassign or close change requests. Senior IT is the change authority.
- No deletes, and no secrets in tickets, KB, email or chat.
- Identity changes are limited to joiner and leaver group moves. Account locks stay off until you switch them on in Guard rails.
- Equipment is tracked, never ordered by an agent.
- Keys are write-only. Every Settings change is backed up and logged with who made it.
