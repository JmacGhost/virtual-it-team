# Connections by role

Every connection the team uses, grouped by the role that uses it. Each agent only gets the connections for its own role.
The Source of Truth (your Claude Code session, which dispatches the work) sees all of them and holds the record for tickets and people.

Add them the easy way: `npm run connect` asks for each key, saves it in `.env`, switches the connection on and reinstalls the agents.
Check what is connected with `npm run connect -- --status`. This file is made from `config/connections.json` (`npm run connect -- --doc`).

Kinds: **token** = an API key or app for the built-in connector · **MCP** = the vendor's own MCP server · **webhook** = a URL and shared secret · **setting** = a value, no key.
Everything is read-only for the agents unless the line says otherwise. Keys only ever go in `.env`.

| Role | Agents | Connections |
|---|---|---|
| Source of Truth | `main` | Company settings; AI for the agents: Claude, ChatGPT (OpenAI), Gemini or Azure OpenAI; Service desk: Jira (built in); HR source of truth; Chat, Slack, Teams and webhooks (Ask IT channel) |
| Identity provider (pick Microsoft or Okta + Google) | `help-desk-triage`, `help-desk-lead`, `help-desk-tech`, `help-desk-access-manager`, `onboarding-coordinator`, `endpoint-engineer`, `security-analyst`, `security-engineer` | Which identity provider you use; Microsoft 365 / Entra ID / Outlook (users, groups, email); Microsoft 365 MCP server (read-only, built in); Microsoft Intune (devices, for the Endpoint Engineer); Okta (users, groups, sign-in); Google Workspace admin (email, sign-outs, phones); Okta MCP server (read-only); Google Workspace MCP server (Gmail, Drive, Calendar, Docs, Sheets, Chat and more); SSO app setup (Access Manager) |
| Help Desk (Triage, Lead, Tech, Access Manager, Incident Manager) | `help-desk-triage`, `help-desk-lead`, `help-desk-tech`, `help-desk-access-manager`, `incident-manager` | Fix documentation (where new fixes are published); Atlassian remote MCP server (Jira) |
| People & Onboarding (Onboarding Coordinator) | `onboarding-coordinator` | BambooHR MCP server (hosted by BambooHR); HiBob (Bob MCP); Onboarding emails |
| IT Assets (IT Asset Manager) | `it-asset-manager` | Firstbase API (built in); Firstbase MCP server (official); Asset register |
| Endpoint Engineer (MDM platform manager) | `endpoint-engineer` | Jamf Pro (built in); Jamf Pro MCP server (community); Update feeds |
| Network Engineer (sites, offices, Wi-Fi) | `network-engineer` | UniFi; Cisco Meraki; Juniper Mist; Palo Alto firewalls; Cisco Meraki MCP server; Juniper Mist MCP server; Weekly network review |
| Security (Analyst, Engineer, Head of Security) | `security-analyst`, `security-engineer`, `head-of-security` | Alert webhooks in (Datadog, Splunk, CrowdStrike, Jamf Protect, Defender); Alerts out to Slack / Teams; CrowdStrike Falcon MCP server; Splunk MCP server; Datadog MCP server; Jamf Protect MCP server; Weekly briefing and posture review |

## Source of Truth

Agents: `main`. Your Claude Code session. Receives every request, hands work out, and sees every connection below. Holds the company-wide settings and the ticket and HR sources of truth.

### Company settings

*setting · needed*. Your email domain, naming prefix and safe mode.

| In `.env` | What to paste |
|---|---|
| `VIT_COMPANY_DOMAIN` | Email domain, e.g. yourcompany.com |
| `VIT_NAME_PREFIX` | Your short company name for app and group names (acme is only the example). Patterns are in config/naming.json |
| `VIT_SIMULATE` | on = simulate anything without keys, off = fail loudly |

Where to get it:
1. Nothing to create.

### AI for the agents: Claude, ChatGPT (OpenAI), Gemini or Azure OpenAI

*setting · optional*. Which AI runs the agents. Leave VIT_AI_PROVIDER as claude to use Claude Code (default). Any other choice runs every agent through scripts/agent-runner.mjs with the same instructions, skills, MCP tools and access levels.

| In `.env` | What to paste |
|---|---|
| `VIT_AI_PROVIDER` | claude, openai, gemini, azure-openai or openai-compatible |
| `VIT_AI_MODEL` | Model (Azure: deployment name) for most agents, e.g. the provider's current flagship model (optional) |
| `VIT_AI_MODEL_FAST` | Cheaper, faster model for the triage agent (optional; defaults to VIT_AI_MODEL) (optional) |
| `VIT_AI_API_KEY` | API key for that provider (not a ChatGPT Plus or Gemini app subscription) (secret) (optional) |
| `VIT_AI_BASE_URL` | Only for Azure OpenAI (https://<resource>.openai.azure.com/openai/v1) or your own server, e.g. Ollama http://<host>:11434/v1 (optional) |

Where to get it:
1. OpenAI: platform.openai.com > API keys.
2. Gemini: aistudio.google.com > Get API key.
3. Azure OpenAI (most Microsoft / Copilot enterprise setups): Azure AI Foundry > your resource > Keys and Endpoint, plus a model deployment.
4. Claude: keep claude here and set ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN (claude setup-token).

### Service desk: Jira (built in)

*token · optional*. Every ticket, subtask and comment, for every agent. Leave empty to use the built-in service desk.

| In `.env` | What to paste |
|---|---|
| `JIRA_BASE_URL` | Jira address, e.g. https://yourcompany.atlassian.net |
| `JIRA_EMAIL` | Email of the Jira service account |
| `JIRA_API_TOKEN` | Jira API token (secret) |
| `JIRA_PROJECT_KEY` | Project key, e.g. IT (optional) |
| `JIRA_SUBTASK_TYPE` | Sub-task issue type name (usually Subtask) (optional) |

Where to get it:
1. Use a service account that can create and edit issues in the IT project only.
2. id.atlassian.com > Security > API tokens > Create API token.

### HR source of truth

*setting · needed*. Who works here, joiners and leavers. Built in today (data/hr/people.json). To read your real HR platform, connect it under People & Onboarding.

Where to get it:
1. Nothing to add here. Import people into data/hr/people.json (shape in data-examples/hr/people.json), or connect BambooHR or HiBob under People & Onboarding.

### Chat, Slack, Teams and webhooks (Ask IT channel)

*webhook · optional*. People message IT from an Ask IT channel in Slack or Teams, Slack DMs or the chat page, and other tools send requests in. Every new channel post is its own ticket; its thread is the conversation.

| In `.env` | What to paste |
|---|---|
| `WEBHOOK_SECRET` | Shared secret for incoming webhooks (openssl rand -hex 24) (secret) |
| `OUTGOING_WEBHOOKS` | Slack/Teams webhook URLs that get new tickets and replies (comma separated) (secret) (optional) |
| `SLACK_BOT_TOKEN` | Slack bot token (xoxb-...) (secret) (optional) |
| `SLACK_APP_TOKEN` | Slack app-level token for Socket Mode (xapp-...) (secret) (optional) |
| `ASK_IT_SLACK_CHANNELS` | Slack Ask IT channel id(s), comma separated (C...) (optional) |
| `ASK_IT_STAFF` | IT staff emails (their posts don't open tickets; thread replies become internal notes) (optional) |
| `TEAMS_REPLY_WEBHOOK` | Teams Workflow URL that replies in the user's thread (post as Flow bot) (secret) (optional) |

Where to get it:
1. Slack: api.slack.com/apps > Create app > Socket Mode on; bot scopes chat:write, im:history, im:read, users:read, users:read.email.
2. Teams: a Workflows (Power Automate) 'When a Teams webhook request is received' flow; paste its URL in OUTGOING_WEBHOOKS.
3. Ask IT channel, Slack: add channels:history and the message.channels bot event, invite the app to the channel, copy its id.
4. Ask IT channel, Teams: two Teams Workflows (new posts in, replies out) and ChannelMessage.Read.All on the Microsoft 365 app. Steps in chat/ASK-IT-CHANNEL.md.


## Identity provider (pick Microsoft or Okta + Google)

Agents: `help-desk-triage`, `help-desk-lead`, `help-desk-tech`, `help-desk-access-manager`, `onboarding-coordinator`, `endpoint-engineer`, `security-analyst`, `security-engineer`. One place for your identity provider. Pick Microsoft 365 or Okta + Google Workspace, then add that side's keys and MCP servers. Help Desk (users, groups, access, SSO), People (joiners and leavers), Endpoint (Intune) and Security (sign-in logs) all use what you set here.

### Which identity provider you use

*setting · needed*. Pick one. The setup then asks only for that side's keys and MCP server, and every role uses it.

| In `.env` | What to paste |
|---|---|
| `VIT_IDENTITY_PROVIDER` | Identity provider: `microsoft` = Microsoft 365: Entra ID, Intune and Outlook, or `okta` = Okta + Google Workspace: Okta sign-in, Gmail and Google devices |

Where to get it:
1. Nothing to create. Changing it later reinstalls the agents for you.

### Microsoft 365 / Entra ID / Outlook (users, groups, email)

*token · needed · only with Microsoft 365*. Find users, add and remove group membership, send onboarding emails, lock leavers (only when allowed), create SSO apps (hidden, test user first).

| In `.env` | What to paste |
|---|---|
| `AZURE_TENANT_ID` | Directory (tenant) ID |
| `AZURE_CLIENT_ID` | Application (client) ID |
| `AZURE_CLIENT_SECRET` | Client secret value (secret) |
| `M365_SENDER_MAILBOX` | Mailbox the team sends from (optional) |
| `M365_ALLOW_ACCOUNT_DISABLE` | true lets agents lock leavers (keep false until you trust it) (optional) |

Switch on: `M365_MODE=live` (the connect script does this).

Where to get it:
1. Entra admin center > App registrations > New registration.
2. API permissions (application, admin consent): User.Read.All, GroupMember.ReadWrite.All, Mail.Send, DeviceManagementManagedDevices.Read.All. For SSO app setup also Application.ReadWrite.All, AppRoleAssignment.ReadWrite.All, Group.ReadWrite.All and User.ReadWrite.All.
3. Only for locking leavers: User.ReadWrite.All and DeviceManagementManagedDevices.PrivilegedOperations.All.
4. Certificates & secrets > New client secret. Limit Mail.Send to the sender mailbox with an Exchange application access policy.

### Microsoft 365 MCP server (read-only, built in)

*setting · needed · only with Microsoft 365*. Lets the Help Desk read users, groups, mail and Teams in Microsoft 365 directly. Started with --read-only, so it cannot change anything.

Where to get it:
1. Nothing to paste: it's switched on when you pick Microsoft.
2. Sign in once with an admin account: npx -y @softeria/ms-365-mcp-server@0.196.0 --org-mode --read-only --login (it shows a code to enter at microsoft.com/devicelogin).

### Microsoft Intune (devices, for the Endpoint Engineer)

*token · needed · only with Microsoft 365*. Devices, compliance, configuration profiles and Message Center posts. Uses the same Entra app as above.

Where to get it:
1. Add these application permissions to the same Entra app: DeviceManagementConfiguration.Read.All, DeviceManagementManagedDevices.Read.All, DeviceManagementServiceConfig.Read.All, ServiceMessage.Read.All. Grant admin consent.

### Okta (users, groups, sign-in)

*token · needed · only with Okta + Google*. Find users, group membership for joiners and leavers, lock leavers (only when allowed), create SSO apps (hidden, test user first).

| In `.env` | What to paste |
|---|---|
| `OKTA_ORG_URL` | Okta address, e.g. https://yourcompany.okta.com |
| `OKTA_API_TOKEN` | Okta API token (secret) |
| `OKTA_ALLOW_ACCOUNT_LOCK` | true lets agents suspend leavers (keep false until you trust it) (optional) |

Switch on: `OKTA_MODE=live` (the connect script does this).

Where to get it:
1. Okta Admin > Security > Administrators: a custom admin role that can read users and manage only your mapped groups (plus apps, for SSO setup).
2. Signed in as that admin: Security > API > Tokens > Create token.
3. Put your Okta group ids in config/okta-group-mapping.json.

### Google Workspace admin (email, sign-outs, phones)

*token · needed · only with Okta + Google*. Send onboarding emails, sign leavers out, block lost phones.

| In `.env` | What to paste |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT_FILE` | Path to the service account JSON key (keep it outside this folder) |
| `GOOGLE_ADMIN_EMAIL` | Admin the service account acts as |
| `GOOGLE_SENDER_MAILBOX` | Mailbox the team sends from (optional) |

Switch on: `GOOGLE_MODE=live` (the connect script does this).

Where to get it:
1. Google Cloud > IAM > Service accounts > create one and a JSON key.
2. Google Admin > Security > API controls > Domain-wide delegation: add its client id with the scopes gmail.send, admin.directory.user.security, admin.directory.device.mobile.action and admin.directory.device.mobile.readonly (full addresses in SETUP-CONNECTIONS.md).

### Okta MCP server (read-only)

*MCP · optional · only with Okta + Google*. Lets the Help Desk and Security look up users, groups, apps, policies and sign-in logs in Okta directly. Only .read scopes, so it cannot change anything.

| In `.env` | What to paste |
|---|---|
| `OKTA_MCP_CLIENT_ID` | Client ID of the Okta API service app |
| `OKTA_MCP_KEY_ID` | Key ID (kid) of its public key (optional) |
| `OKTA_MCP_PRIVATE_KEY` | Private key (PEM, one line); empty = browser sign-in (secret) (optional) |

MCP server `okta` in `config/extra-mcp-servers.json` · docs: https://github.com/okta/okta-mcp-server. Agents: `help-desk-tech`, `help-desk-access-manager`, `help-desk-lead`, `security-analyst`, `security-engineer`. All its tools (read-only scopes only).

Where to get it:
1. Okta Admin > Applications > Create App Integration > API Services, client auth Public key / Private key.
2. Okta API Scopes: grant okta.users.read, okta.groups.read, okta.apps.read, okta.policies.read, okta.logs.read only.
3. Needs uv installed on this machine (brew install uv).

### Google Workspace MCP server (Gmail, Drive, Calendar, Docs, Sheets, Chat and more)

*MCP · optional · only with Okta + Google*. Lets the Access Manager, Help Desk and Security Analyst look things up across Google: a mailbox's messages, who a Drive folder is shared with, calendars, shared drives. Runs with --read-only; anything that changes Google (sharing, delegation, mail settings) goes to senior IT as a change request.

| In `.env` | What to paste |
|---|---|
| `GOOGLE_OAUTH_CLIENT_ID` | OAuth client ID (Desktop app) from Google Cloud |
| `GOOGLE_OAUTH_CLIENT_SECRET` | OAuth client secret (secret) |
| `USER_GOOGLE_EMAIL` | The IT admin account it signs in as |

MCP server `google-workspace` in `config/extra-mcp-servers.json` · docs: https://github.com/taylorwilsdon/google_workspace_mcp. Agents: `help-desk-access-manager`, `help-desk-lead`, `help-desk-tech`, `security-analyst`. All its tools (read-only scopes only).

Where to get it:
1. Google Cloud > APIs & Services: enable the Gmail, Drive, Calendar, Docs, Sheets and Chat APIs (the ones you want).
2. Credentials > Create credentials > OAuth client ID > Desktop app. Copy the client ID and secret.
3. Needs uv installed on this machine (brew install uv). The first time it runs it opens a browser to sign in as USER_GOOGLE_EMAIL.
4. Docs: https://github.com/taylorwilsdon/google_workspace_mcp

### SSO app setup (Access Manager)

*setting · optional*. Creates SAML/OIDC apps from an admin guide, hidden and assigned to a test user, released only after the requester replies 'approve release'.

| In `.env` | What to paste |
|---|---|
| `VIT_ALLOW_SSO_SETUP` | true lets the Access Manager create apps in Okta or Entra |
| `VIT_SSO_RELEASE_APPROVER` | Who must approve releases (empty = the person who asked) (optional) |

Where to get it:
1. Uses the Okta token or the Entra app above. Okta: the admin role also needs to manage apps. Entra: the extra SSO permissions listed above.
2. Every new SSO app first goes to senior IT as a change request.


## Help Desk (Triage, Lead, Tech, Access Manager, Incident Manager)

Agents: `help-desk-triage`, `help-desk-lead`, `help-desk-tech`, `help-desk-access-manager`, `incident-manager`. Works the service desk, users' accounts and devices, access requests, SSO app setup and major incidents. Its identity provider, email and SSO connections are under Identity provider.

### Fix documentation (where new fixes are published)

*webhook · optional*. Every fix that isn't already a known fix is written up as a KB article and sent here. The ticket gets the link. Use a URL, an email address, or both. With neither, articles stay in kb/ on this machine.

| In `.env` | What to paste |
|---|---|
| `DOCS_PUBLISH_URL` | URL the article is POSTed to as JSON (Power Automate, Zapier, Make, n8n, or your own endpoint that files it in Confluence, SharePoint, Notion or Google Drive) (optional) |
| `DOCS_PUBLISH_TOKEN` | Bearer token for that URL, if it needs one (secret) (optional) |
| `DOCS_PUBLISH_EMAIL` | Email address(es) the article is sent to, comma separated (sent from the company mailbox) (optional) |
| `DOCS_LINK_BASE` | Link to the folder or space where people read the docs (the ticket link becomes <this>/<article>.md unless the URL replies with its own link) (optional) |

Where to get it:
1. URL: make a flow that starts with 'When an HTTP request is received' (Power Automate) or a 'Catch hook' (Zapier), add a step that creates the page or file from title and markdown, and reply with JSON {"url": "<link to the new page>"}.
2. Email: any mailbox or distribution list your docs team watches, or a Confluence/SharePoint/Notion email-in address. It's sent through the identity provider's mailbox, so email must be live there (until then it's saved to data/outbox/).
3. Payload sent to the URL: {title, file, markdown, ticket, source}.

### Atlassian remote MCP server (Jira)

*MCP · optional*. Extra Jira and Confluence search for the Help Desk. The built-in Jira connection above already covers tickets.

MCP server `atlassian` in `config/extra-mcp-servers.json` · docs: https://github.com/atlassian/atlassian-mcp-server. Agents: `help-desk-lead` (lead), `help-desk-triage` (editor), `help-desk-tech` (editor), `help-desk-access-manager` (editor), `incident-manager` (editor), `security-analyst` (viewer), `head-of-security` (viewer). Each agent gets the tools for its level: Viewer reads, Editor also updates, Lead gets every listed tool (`npm run access`).

Where to get it:
1. Nothing to paste: run /mcp in claude once and sign in with Atlassian.
2. Then ask Claude to list the atlassian tools and copy the read-only ones (search, get) into allow in config/extra-mcp-servers.json.


## People & Onboarding (Onboarding Coordinator)

Agents: `onboarding-coordinator`. Runs joiners and leavers and looks after how the HR platform is set up and used.

### BambooHR MCP server (hosted by BambooHR)

*MCP · optional*. Read employees, start dates, managers and leavers straight from BambooHR.

| In `.env` | What to paste |
|---|---|
| `BAMBOOHR_SUBDOMAIN` | The part of your BambooHR address before .bamboohr.com |

MCP server `bamboohr` in `config/extra-mcp-servers.json` · docs: https://documentation.bamboohr.com/docs/mcp-server. Agents: `onboarding-coordinator`. Only the tools listed in `allow`.

Where to get it:
1. A BambooHR admin turns on Settings > Apps > AI Connectors for your access level.
2. Then run /mcp in claude and sign in with BambooHR (OAuth, nothing to paste).
3. Ask Claude to list the bamboohr tools and copy the read-only ones into allow.

### HiBob (Bob MCP)

*MCP · optional*. Read people data from Bob, with the signed-in person's own Bob permissions.

MCP server `hibob` in `config/extra-mcp-servers.json` · docs: https://www.hibob.com/platform/core/ai/mcp. Agents: `onboarding-coordinator`. Only the tools listed in `allow`.

Where to get it:
1. A Bob admin turns on Bob MCP. Copy the MCP URL from apidocs.hibob.com; the script asks for it.
2. Run /mcp in claude and sign in with Bob.

### Onboarding emails

*setting · needed*. Welcome, laptop choice and leaver emails. They go out through the Microsoft 365 or Google mailbox set up under Help Desk.

Where to get it:
1. Edit the wording in config/email-templates/.


## IT Assets (IT Asset Manager)

Agents: `it-asset-manager`. Owns the asset register and every device: joiners, movers and leavers through Firstbase, broken and lost kit, refreshes.

### Firstbase API (built in)

*token · needed*. Register new starters, order their kit, start returns for leavers.

| In `.env` | What to paste |
|---|---|
| `FIRSTBASE_API_KEY` | Firstbase API key (secret) |
| `FIRSTBASE_PORTAL_URL` | Firstbase portal address (optional) |

Where to get it:
1. Firstbase > Settings > API > create a key.
2. Map departments to packages in config/firstbase-packages.json.

### Firstbase MCP server (official)

*MCP · optional*. Look up orders, inventory and people in Firstbase directly.

MCP server `firstbase` in `config/extra-mcp-servers.json` · docs: https://support.firstbase.com/hc/en-us/articles/43369902965783--Firstbase-MCP-Server. Agents: `it-asset-manager`. Only the tools listed in `allow`.

Where to get it:
1. A Firstbase admin turns on the MCP Server toggle, sets each tool area (Orders, Inventory, People) to read only, and copies the URL from the mcp_servers snippet. The script asks for it.
2. Run /mcp in claude and sign in with your company SSO.

### Asset register

*setting · needed*. The list of every device, owner and age (data/assets.json).

| In `.env` | What to paste |
|---|---|
| `VIT_REFRESH_YEARS` | Devices this many years old are due a refresh |
| `VIT_ASSET_REVIEW_EVERY_HOURS` | How often the register is reviewed (168 = weekly) |

Where to get it:
1. Export from Firstbase or your MDM into data/assets.json (shape in data-examples/assets.json).


## Endpoint Engineer (MDM platform manager)

Agents: `endpoint-engineer`. Owns the MDM platforms: Intune and Jamf Pro, device compliance, OS and security updates. Read-only. Intune is set up under Identity provider.

### Jamf Pro (built in)

*token · needed*. Macs, iPhones and iPads: inventory, check-ins, OS versions and profiles.

| In `.env` | What to paste |
|---|---|
| `JAMF_URL` | Jamf Pro address, e.g. https://yourcompany.jamfcloud.com |
| `JAMF_CLIENT_ID` | API client ID |
| `JAMF_CLIENT_SECRET` | API client secret (secret) |

Switch on: `JAMF_MODE=live` (the connect script does this).

Where to get it:
1. Jamf Pro > Settings > API roles and clients.
2. Role: Read Computers, Read Mobile Devices, Read macOS Configuration Profiles, Read iOS Configuration Profiles.
3. API client with that role > Generate client secret.

### Jamf Pro MCP server (community)

*MCP · optional*. Extra Jamf Pro look-ups. Made by the community, not Jamf, so check it before you turn it on. Reuses the Jamf keys above.

MCP server `jamf-pro` in `config/extra-mcp-servers.json` · docs: https://github.com/dbankscard/jamf-mcp-server. Agents: `endpoint-engineer`. Only the tools listed in `allow`.

Where to get it:
1. Follow its README (github.com/dbankscard/jamf-mcp-server) for the start command; the script asks for it.

### Update feeds

*setting · needed*. Weekly Microsoft, Apple (SOFA), Jamf, Okta and MacAdmins news. Public, no keys.

| In `.env` | What to paste |
|---|---|
| `VIT_ENDPOINT_REVIEW_EVERY_HOURS` | How often the devices are reviewed (168 = weekly) |

Where to get it:
1. Add or remove feeds in config/update-feeds.json. Standards in config/endpoint-baseline.json.


## Network Engineer (sites, offices, Wi-Fi)

Agents: `network-engineer`. Every site's network and Wi-Fi, new-site projects and the weekly health check. Read-only.

### UniFi

*token · optional*. Sites, devices, Wi-Fi and clients.

| In `.env` | What to paste |
|---|---|
| `UNIFI_API_KEY` | Site Manager API key (unifi.ui.com) (secret) (optional) |
| `UNIFI_CONSOLE_URL` | Local console address (optional) (optional) |
| `UNIFI_LOCAL_API_KEY` | Local Network app API key (optional) (secret) (optional) |

Switch on: `UNIFI_MODE=live` (the connect script does this).

Where to get it:
1. unifi.ui.com > API > Create API key (read-only), and/or the Network app > Settings > Control Plane > Integrations.

### Cisco Meraki

*token · optional*. Networks, devices, SSIDs.

| In `.env` | What to paste |
|---|---|
| `MERAKI_API_KEY` | Meraki API key from a read-only org admin (secret) |
| `MERAKI_ORG_ID` | Organisation ID |

Switch on: `MERAKI_MODE=live` (the connect script does this).

Where to get it:
1. Dashboard > Organization > Administrators: a read-only admin. Signed in as them: My profile > API access > Generate key.

### Juniper Mist

*token · optional*. Sites, APs, WLANs.

| In `.env` | What to paste |
|---|---|
| `MIST_API_TOKEN` | Org API token (Observer role) (secret) |
| `MIST_ORG_ID` | Org ID |
| `MIST_HOST` | API host, e.g. api.mist.com or api.eu.mist.com (optional) |

Switch on: `MIST_MODE=live` (the connect script does this).

Where to get it:
1. Mist > Organization > Settings > API Token > Create, role Observer.

### Palo Alto firewalls

*token · optional*. Firewall health, versions and HA.

| In `.env` | What to paste |
|---|---|
| `PANOS_HOSTS` | Firewall or Panorama addresses (comma separated) |
| `PANOS_API_KEY` | API key of a read-only admin (secret) |

Switch on: `PANOS_MODE=live` (the connect script does this).

Where to get it:
1. Device > Admin Roles: a role with XML API read only. Create an admin with it and generate its API key.

### Cisco Meraki MCP server

*MCP · optional*. Meraki's own MCP server. Reuses MERAKI_API_KEY.

MCP server `meraki` in `config/extra-mcp-servers.json` · docs: https://developer.cisco.com/meraki/api-v1/mcp-server/. Agents: `network-engineer`. Only the tools listed in `allow`.

Where to get it:
1. Start command from developer.cisco.com/meraki/api-v1/mcp-server/; the script asks for it.

### Juniper Mist MCP server

*MCP · optional*. Mist's own MCP server. Reuses MIST_API_TOKEN. Needs uv.

MCP server `mist` in `config/extra-mcp-servers.json` · docs: https://www.juniper.net/documentation/us/en/software/mist/mist-aiops/topics/concept/juniper-mist-mcp-claude.html. Agents: `network-engineer`. Only the tools listed in `allow`.

Where to get it:
1. Nothing more to paste.

### Weekly network review

*setting · needed*. How often every site is checked.

| In `.env` | What to paste |
|---|---|
| `VIT_NETWORK_REVIEW_EVERY_HOURS` | Hours between reviews (168 = weekly) |

Where to get it:
1. Standards in config/network-baseline.json.


## Security (Analyst, Engineer, Head of Security)

Agents: `security-analyst`, `security-engineer`, `head-of-security`. Alerts become tickets, the Analyst investigates, the Engineer reviews posture, the Head of Security watches the threat landscape. Read-only on every security tool.

### Alert webhooks in (Datadog, Splunk, CrowdStrike, Jamf Protect, Defender)

*webhook · needed*. Every alert becomes a ticket. Each tool posts to http://<this machine>:4318/webhook/security/<tool> with this secret.

| In `.env` | What to paste |
|---|---|
| `SECURITY_WEBHOOK_SECRET` | Shared secret the tools send as x-vit-secret (openssl rand -hex 24) (secret) |

Where to get it:
1. Make the gateway reachable from the internet (a tunnel or your proxy), then add the webhook in each tool: see SETUP-CONNECTIONS.md step 12.

### Alerts out to Slack / Teams

*webhook · optional*. Instant messages for new alerts.

| In `.env` | What to paste |
|---|---|
| `SECURITY_ALERT_WEBHOOKS` | Slack incoming webhook and/or Teams Workflows URLs (comma separated) (secret) |
| `SECURITY_NOTIFY_MIN_SEVERITY` | Lowest severity to announce: info, low, medium, high, critical (optional) |

Where to get it:
1. Slack: api.slack.com/apps > Incoming Webhooks > add to your security channel.
2. Teams: channel > Workflows > 'Post to a channel when a webhook request is received'.

### CrowdStrike Falcon MCP server

*MCP · optional*. Detections, incidents and hosts in Falcon. Needs uv.

| In `.env` | What to paste |
|---|---|
| `FALCON_CLIENT_ID` | Falcon API client ID |
| `FALCON_CLIENT_SECRET` | Falcon API client secret (secret) |
| `FALCON_BASE_URL` | API base URL for your cloud (optional) |

MCP server `crowdstrike` in `config/extra-mcp-servers.json` · docs: https://github.com/CrowdStrike/falcon-mcp. Agents: `security-analyst`, `security-engineer`, `head-of-security`. Only the tools listed in `allow`.

Where to get it:
1. Falcon > Support and resources > API clients and keys > Add new API client, Read scopes only (Alerts, Hosts, Incidents, Detections).

### Splunk MCP server

*MCP · optional*. Search your Splunk logs.

| In `.env` | What to paste |
|---|---|
| `SPLUNK_MCP_TOKEN` | Splunk token for a read-only user (secret) |

MCP server `splunk` in `config/extra-mcp-servers.json` · docs: https://developer.cisco.com/codeexchange/github/repo/CiscoDevNet/Splunk-MCP-Server-official/. Agents: `security-analyst`, `security-engineer`, `head-of-security`. Only the tools listed in `allow`.

Where to get it:
1. Install the Splunk MCP Server app, create a token for a user that can only search; the script asks for its URL.

### Datadog MCP server

*MCP · optional*. Logs, monitors and security signals in Datadog.

| In `.env` | What to paste |
|---|---|
| `DD_API_KEY` | Datadog API key (secret) |
| `DD_APP_KEY` | Datadog application key with read scopes (secret) |

MCP server `datadog` in `config/extra-mcp-servers.json` · docs: https://docs.datadoghq.com/bits_ai/mcp_server/. Agents: `security-analyst`, `security-engineer`, `head-of-security`. Only the tools listed in `allow`.

Where to get it:
1. Datadog > Organization settings > API keys and Application keys (scope it to read). The script asks for the MCP URL for your Datadog site.

### Jamf Protect MCP server

*MCP · optional*. Mac threat alerts in Jamf Protect, if your Jamf account offers an MCP server.

MCP server `jamf-protect` in `config/extra-mcp-servers.json` · docs: https://learn.jamf.com/. Agents: `security-analyst`, `security-engineer`, `head-of-security`. Only the tools listed in `allow`.

Where to get it:
1. The script asks for its start command.

### Weekly briefing and posture review

*setting · needed*. How often the Head of Security briefs and the Engineer reviews.

| In `.env` | What to paste |
|---|---|
| `VIT_SECURITY_BRIEFING_EVERY_HOURS` | Hours between briefings (168 = weekly) |
| `VIT_SECURITY_REVIEW_EVERY_HOURS` | Hours between posture reviews (168 = weekly) |

Where to get it:
1. Your tools list: config/security-stack.json. Controls: config/security-baseline.json.

## Adding an MCP server that is not on this list

Run `npm run connect -- --add`. Give it a name, the command that starts it (or its URL for a hosted server), the keys it needs and the roles that use it.
It is added to `config/extra-mcp-servers.json` and to this list under those roles, its keys go in `.env`, and the server is asked for its tools:
the read-only ones (get, list, search…) are suggested and only the ones you accept are given to the agents. `npm run connect -- --tools <name>` redoes that later,
for example after signing in to a hosted server with `/mcp` in claude.
