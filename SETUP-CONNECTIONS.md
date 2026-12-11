# Connecting your own systems

The Virtual IT Team runs fully simulated until you add your keys. Add only what you have;
anything left empty stays simulated (`VIT_SIMULATE=on`).

**The quick way:** `npm run connect`. It goes role by role (Source of Truth, Help Desk, People & Onboarding, IT Assets,
Endpoint, Network, Security), asks for each key, saves it in `.env`, switches the connection on and reinstalls the
agents so each role gets only its own connections. `npm run connect -- --role security` does one role;
`npm run connect -- --status` shows what's connected. The full list of what each role uses, and where to get
every key, is in **CONNECTIONS-BY-ROLE.md**. The steps below are the same thing by hand.

**Not on the list?** `npm run connect -- --add` adds any MCP server (another vendor's, or one you built): give it a
name, the command that starts it (or its URL), its keys and the roles that use it. It asks the server for its tools
and suggests the read-only ones; only those are given to the agents. `npm run connect -- --tools <name>` redoes that later.

1. **Claude Code**: install it (`npm install -g @anthropic-ai/claude-code`) and sign in with `claude`.
2. **Service desk (Jira)**: in `.env` set `SERVICEDESK_BACKEND=jira`, `JIRA_BASE_URL`, `JIRA_EMAIL`,
   `JIRA_API_TOKEN` (id.atlassian.com > Security > API tokens), `JIRA_PROJECT_KEY`, `JIRA_SUBTASK_TYPE`.
   **Jira Service Management MCP server** (built in, off until you switch it on) is something else: tickets stay in the team's own
   service desk, and the agents can also look up requests, alerts and on-call in Jira Service Management. It uses Atlassian's own
   MCP server and passes on only a safe list of tools: agents can't approve requests there.
   1. Atlassian Administration > Rovo > Rovo MCP server > Authentication: allow API tokens.
   2. id.atlassian.com > Security > API tokens > **Create API token with scopes**, app **Rovo MCP**: `read:jsm:agent-interface`,
      `read:jira:agent-interface`, `search:jira:agent-interface`. Add `write:jsm:agent-interface` and `write:jira:agent-interface`
      only if agents may change requests.
   3. Put `ATLASSIAN_SITE`, `ATLASSIAN_EMAIL` and `ATLASSIAN_API_TOKEN` in Settings > Keys and switch on **jsm** in Settings > Tools.
   **Copy tickets to Jira:** switch on **Copy new tickets to Jira Service Management** in Settings > Guard rails (the token then needs
   the two write scopes). Every new ticket is also created in Jira, the conversation is added with the name of whoever wrote each message, and the status follows.
   Jira needs a resolution called **Done** (Jira admin settings > Work items > Resolutions), or finished requests stay in its open lists.
   Change requests, project steps, joiner/leaver work and the agents' internal notes
   aren't copied.
   **Work on requests from Jira:** switch on **Work on new requests raised in Jira** in the same place. A new request becomes a ticket
   here and goes to triage. The team's public replies are sent to the person in Jira, under the name of the account that made the token, and what they
   answer comes back. Comments from anyone else in Jira arrive as internal notes and never count as an approval. Closing a request in Jira closes
   our ticket. Requests raised before you switched it on are left alone, and attachments stay in Jira. Every new request starts the AI, so keep the
   hourly limit low if anyone can raise requests in your portal or by email.
   Agents start as Viewer (look things up). Editor can raise, move and comment on requests; what they write can reach your customers,
   under the name of the account that made the token.
3. **Identity provider: pick one, set it up in one place.** `npm run connect` asks this first (or set
   `VIT_IDENTITY_PROVIDER=microsoft` or `okta` in `.env`), then asks only for that side's keys and MCP servers, and every role
   uses them: Help Desk (users, groups, access, SSO), People (joiners and leavers), Endpoint (Intune) and Security (sign-in logs).
   `npm run connect -- --role identity` does just this part. Changes in your identity provider still go to senior IT first.

   **3a. Microsoft 365 / Entra ID / Intune** (`VIT_IDENTITY_PROVIDER=microsoft`): create an app registration
   in Entra ID, give it the Graph application permissions below, grant admin consent, then set `M365_MODE=live`,
   `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `M365_SENDER_MAILBOX`.
   - User.Read.All, Group.ReadWrite.All (or GroupMember.ReadWrite.All), Mail.Send,
     DeviceManagementManagedDevices.Read.All
   - Only for an Ask IT channel in Teams: ChannelMessage.Read.All (reads replies in ticket threads)
   - Only for locking leavers: User.ReadWrite.All, DeviceManagementManagedDevices.PrivilegedOperations.All,
     and `M365_ALLOW_ACCOUNT_DISABLE=true`
   - Limit Mail.Send to the sender mailbox with an Exchange application access policy.
   - For the Endpoint Engineer (read-only): DeviceManagementConfiguration.Read.All, DeviceManagementManagedDevices.Read.All,
     DeviceManagementServiceConfig.Read.All, and ServiceMessage.Read.All (Message Center posts for the weekly digest).
     Set your standards in `config/endpoint-baseline.json`.
   - **Jamf Pro** (optional, for Macs, iPhones and iPads; works with Intune or on its own): in Jamf Pro go to
     Settings > API roles and clients. Create a role with Read Computers, Read Mobile Devices, Read macOS
     Configuration Profiles and Read iOS Configuration Profiles, then an API client with that role. Put
     `JAMF_MODE=live`, `JAMF_URL` (e.g. https://yourcompany.jamfcloud.com), `JAMF_CLIENT_ID` and `JAMF_CLIENT_SECRET` in `.env`.
   - **Update feeds** need nothing: Apple releases come from the MacAdmins SOFA feed, plus Microsoft, Jamf, Okta,
     Kandji and MacAdmins blogs. Add or remove feeds in `config/update-feeds.json`.
   - Put the Entra group ids in `config/m365-group-mapping.json`.
   - **Microsoft (Entra groups) MCP server** (built in, off until you switch it on): lets the Access Manager create groups and
     add or remove people in your real Entra, each only after senior IT approved that exact change. It has its own keys, so the
     rest of the team can stay simulated. Make an Entra app for it with the application permissions **Group.Create**,
     **GroupMember.ReadWrite.All** and **User.Read.All**, grant admin consent, put `MS_TENANT_ID`, `MS_CLIENT_ID` and
     `MS_CLIENT_SECRET` in Settings > Keys, and switch on **microsoft** in Settings > Tools. Microsoft doesn't know about
     approvals, so keep the secret private: anyone who has it can change group members directly.
   - **HR to Microsoft Entra accounts** (built in, off until you switch it on; Settings > Keys): People Tech creates each
     joiner's Entra account from their HR record, one change request each, after senior IT approves. Use it when Entra's
     inbound provisioning isn't available (it needs Entra ID P1). Make a **separate** Entra app (e.g. *Virtual IT HR Sync*)
     with only the application permission **User.ReadWrite.All** and admin consent, so the agents' app never creates people.
     Keys: `HRSYNC_CLIENT_ID` and `HRSYNC_CLIENT_SECRET` (it uses `MS_TENANT_ID`); set `HRSYNC_UPN_DOMAIN` if new sign-in
     names use a domain other than `VIT_COMPANY_DOMAIN` (e.g. `yourcompany.onmicrosoft.com`). The first password is random
     and never stored: a person sets one in Entra and gives it to the starter. It never deletes, disables or licenses.
   - **Microsoft 365 MCP server** (built in, read-only): switched on automatically when you pick Microsoft. Sign in once
     with an admin account: `npx -y @softeria/ms-365-mcp-server@0.196.0 --org-mode --read-only --login`.

   **3b. Okta + Google Workspace** (`VIT_IDENTITY_PROVIDER=okta`):
   - **Okta**: Admin > Security > API > Tokens > Create token, made by an admin with a custom role that can
     read users, manage membership of only your mapped groups, and (for leavers) suspend users and clear sessions.
     Set `OKTA_MODE=live`, `OKTA_ORG_URL` (https://yourcompany.okta.com), `OKTA_API_TOKEN`.
     Put the Okta group ids (00g...) in `config/okta-group-mapping.json`. If Okta pushes groups to Google,
     Google groups follow automatically.
   - **Google Workspace**: in Google Cloud create a service account and a JSON key (store it outside this
     folder). In Google Admin > Security > API controls > Domain-wide delegation, add its client id with these scopes:
     `https://www.googleapis.com/auth/gmail.send`,
     `https://www.googleapis.com/auth/admin.directory.user.security`,
     `https://www.googleapis.com/auth/admin.directory.device.mobile.action`,
     `https://www.googleapis.com/auth/admin.directory.device.mobile.readonly`.
     Set `GOOGLE_MODE=live`, `GOOGLE_SERVICE_ACCOUNT_FILE` (path to the key), `GOOGLE_ADMIN_EMAIL` (an admin it
     acts as), `GOOGLE_SENDER_MAILBOX` (the IT mailbox emails come from).
   - **Okta MCP server** (optional, read-only): an Okta API Services app with only `.read` scopes; set `OKTA_MCP_CLIENT_ID`
     (and a key pair, or leave it for browser sign-in). Needs `uv`.
   - **Google Workspace MCP server** (optional, read-only): Gmail, Drive, Calendar, Docs, Sheets and Chat for the Access
     Manager, Help Desk and Security Analyst. In Google Cloud enable those APIs, create an OAuth client (Desktop app), and set
     `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` and `USER_GOOGLE_EMAIL` (the IT admin it signs in as). It runs with
     `--read-only`; anything that changes Google (sharing, delegation, mail settings) is raised as a change request.
   - Only for locking leavers: `OKTA_ALLOW_ACCOUNT_LOCK=true`. It suspends the Okta user (reversible), ends Okta
     sessions, signs them out of Google and blocks their Google-managed phones. Laptops are locked in your MDM.
4. **Firstbase**: set `FIRSTBASE_API_KEY` (Firstbase Settings > API).
5. **HR (source of truth)**: put your export or API mapping in `config/` (see `data-examples/` for the
   shape). The demo company lives in `data/hr/people.json`.
   **BambooHR** (built in, read-only): Settings > Keys > *BambooHR (API key)* sets `HR_PROVIDER=bamboohr`; paste
   `BAMBOOHR_SUBDOMAIN` (the part before .bamboohr.com) and `BAMBOOHR_API_KEY` (My Account > API Keys, made by an admin).
   No BambooHR app is needed, so it works on a trial. HR keeps adding starters and leavers in BambooHR; the team reads it
   at most once a minute.
6. **Access requests and assets**: list what people can request in `config/requestable-access.json` (real group ids, and who approves: `manager` or an email). Apps the team sets up itself are added automatically with their owner as approver (`data/app-register.json`). Put your device list in `data/assets.json` (shape in `data-examples/assets.json`; export from Firstbase or your MDM).
7. **Groups and packages**: map departments to groups (Microsoft 365 or Okta) and device packages in `config/`.
8. **Your domain**: `VIT_COMPANY_DOMAIN`.
   **Your naming prefix**: `VIT_NAME_PREFIX`, your short company name for app and group names (`acme` is only the example). The patterns themselves (`<co>-<app>`, `<co>-app-<app>-users|admins`, `<co>-dept-<team>`, `<co>-all-staff`) are a template in `config/naming.json`: change them to suit your company.
9. **Fix documentation (where new fixes are published).** Every fix that isn't already a known fix is written up as a
   KB article before the ticket can be resolved, and the ticket gets the link. Known or recurring fixes just link their
   existing article. Run `npm run connect -- --role helpdesk`, or set in `.env`:
   - `DOCS_PUBLISH_URL` (and `DOCS_PUBLISH_TOKEN` if needed): the article is POSTed there as JSON
     `{title, file, markdown, ticket, source}`. Point it at a Power Automate, Zapier, Make or n8n flow that creates the page
     in Confluence, SharePoint, Notion or Google Drive and replies `{"url": "<link>"}`; that link goes on the ticket.
   - `DOCS_PUBLISH_EMAIL`: one or more addresses (a docs team, a distribution list, or a Confluence/SharePoint email-in
     address). It's sent from the company mailbox and saved to `data/outbox/` until email is live.
   - `DOCS_LINK_BASE`: the folder or space people read the docs in; the link becomes `<DOCS_LINK_BASE>/<article>.md`. Until articles have a web address, people get the steps in the message and no link.
   - None set: articles stay in `kb/` and the ticket links `kb/<article>.md`.

10. **Chat and webhooks (optional)**. All of these run inside `npm run listen`.
   - **Any tool, incoming:** set `WEBHOOK_SECRET` to a long random value. Tools POST to
     `https://<your-public-url>/webhook/inbound` with header `x-vit-secret` and JSON `{"from","text"}`.
     The gateway listens on 127.0.0.1:4318, so give it a public HTTPS address with a tunnel
     (Cloudflare Tunnel, ngrok, or Microsoft dev tunnels: `devtunnel host -p 4318`).
   - **Any tool, outgoing:** put the tool's webhook URLs, comma-separated, in `OUTGOING_WEBHOOKS`.
   - **Slack, two-way (recommended for Slack):** at api.slack.com/apps create an app, turn on Socket Mode,
     make an app-level token with `connections:write` (`SLACK_APP_TOKEN`), add bot scopes `chat:write`,
     `im:history`, `users:read`, `users:read.email`, subscribe to the bot event `message.im`, enable the
     Messages tab under App Home, install it and copy the bot token (`SLACK_BOT_TOKEN`). Users DM the app.
     Needs Node.js 22 or newer.
   - **Slack, notifications only:** create an incoming webhook and add its URL to `OUTGOING_WEBHOOKS`.
   - **Ask IT channel (Slack or Teams, recommended):** people post in one shared channel. Every new post
     is its own ticket, the conversation happens in its thread, and IT's answers come back into that thread.
     IT staff (`ASK_IT_STAFF`) don't open tickets; their thread replies become internal notes.
     Slack: add `channels:history` and the `message.channels` event, invite the app, set `ASK_IT_SLACK_CHANNELS`.
     Teams: two Teams Workflows plus `TEAMS_REPLY_WEBHOOK`, and `ChannelMessage.Read.All` on the Microsoft 365
     app to read thread replies. Step by step: [chat/ASK-IT-CHANNEL.md](chat/ASK-IT-CHANNEL.md).
   - **Microsoft Teams, one-to-one with the Flow bot (older way):**
     1. Replies to users: flow "When an HTTP request is received" then "Post message in a chat or channel"
        (Post as Flow bot, Post in Chat with Flow bot, Recipient `to`, Message `text`). Add its URL to `OUTGOING_WEBHOOKS`.
     2. Messages from users: a Teams trigger then "Get user profile" for the sender's email, then an HTTP POST
        to `/webhook/inbound` with `{"from": <email>, "text": <message>, "source": "teams"}` and the `x-vit-secret` header.

Then load the keys and start: `set -a; . ./.env; set +a; claude` (or `npm run listen` for hands-free).

11. **Network (optional), for the Network Engineer.** Read-only API keys; turn on any mix in `.env`:
   - **UniFi**: `UNIFI_MODE=live` and `UNIFI_API_KEY` from unifi.ui.com > API (Site Manager: sites and devices).
     For Wi-Fi settings too, add `UNIFI_CONSOLE_URL` (e.g. https://192.168.1.1) and `UNIFI_LOCAL_API_KEY`
     (UniFi Network > Settings > Control Plane > Integrations).
   - **Cisco Meraki**: `MERAKI_MODE=live`, `MERAKI_API_KEY` (an org read-only admin's key), `MERAKI_ORG_ID`.
   - **Juniper Mist**: `MIST_MODE=live`, `MIST_API_TOKEN` (an Observer-role token), `MIST_ORG_ID`, and `MIST_HOST`
     if you're not on api.mist.com (for example api.eu.mist.com).
   - **Palo Alto**: `PANOS_MODE=live`, `PANOS_HOSTS` (comma list of firewall addresses), `PANOS_API_KEY` from a
     read-only admin role. Firewalls with self-signed certificates need `NODE_EXTRA_CA_CERTS` pointing at your CA.
   - **Vendors' own MCP servers** (Cisco Meraki's official server, Juniper Mist, HPE Aruba, Fortinet, Cisco Catalyst
     Center and others): add them in `config/extra-mcp-servers.json` (set `enabled`, the command from the vendor's
     docs, and in `allow` the exact names of their read-only tools only), then run `npm run install-config`.
     The agents can use only the tools you list there, so a vendor server can't change your network through them.
   - Standards in `config/network-baseline.json`; project checklists in `config/network-project-templates.json`.
   - `VIT_NETWORK_REVIEW_EVERY_HOURS=168` runs the weekly check of every site (0 = off).

12. **SSO app setup (optional).** The Access Manager can create SAML/OIDC apps from an admin guide, staged behind a
   test user. It stays simulated until you set `VIT_ALLOW_SSO_SETUP=true`. Extra rights it needs:
   - **Okta**: an API token from an admin with Application Administrator, Group Administrator and permission to
     create users (or a custom admin role with those), on top of the existing token.
   - **Entra**: Application.ReadWrite.All, AppRoleAssignment.ReadWrite.All, Group.ReadWrite.All and User.ReadWrite.All
     (application permissions, admin consent). Custom SAML claims beyond name and email are added by a person.
   - Optional `VIT_SSO_RELEASE_APPROVER` (an email) if someone other than the requester signs off releases.
   - Secrets (OIDC client secrets, Entra test users' temporary passwords) are saved only in `data/secrets/` on the IT
     machine: `npm run sso-secret <app>`.

13. **Security alerts and the security team (optional).**
   - **Where alerts go:** `POST http://<IT machine>:4318/webhook/security/<source>` (source = `datadog`, `splunk`,
     `crowdstrike`, `jamf-protect`, `defender` or anything). Set `SECURITY_WEBHOOK_SECRET` and send it as the
     `x-vit-secret` header, or as `?key=` for tools that can't set headers (Splunk). To reach it from cloud tools,
     put it behind your reverse proxy or a tunnel (Cloudflare Tunnel, ngrok); the gateway only listens on this machine.
   - **Datadog**: Integrations > Webhooks > New, URL above, custom header `x-vit-secret`, payload
     `{"source":"datadog","alert_id":"$ALERT_ID","title":"$EVENT_TITLE","priority":"$ALERT_PRIORITY","alert_transition":"$ALERT_TRANSITION","host":"$HOSTNAME","link":"$LINK","text":"$EVENT_MSG"}`;
     then add `@webhook-<name>` to your security monitors / detection rules.
   - **Splunk**: on the alert, add the Webhook action with URL `.../webhook/security/splunk?key=<secret>` (Splunk sends search name, results link and the first result).
   - **CrowdStrike**: Falcon Fusion SOAR workflow, trigger "New detection/alert", action Webhook to `.../webhook/security/crowdstrike`
     with the header; include detection name, severity, hostname, user and the Falcon link.
   - **Jamf Protect**: Configuration > Actions > add an HTTP endpoint (the URL above) to the action config used by your plans.
   - **Microsoft Defender / Sentinel**: a Logic App or Power Automate flow on new incidents, HTTP POST to `.../webhook/security/defender`.
   - **Slack / Teams**: put a Slack incoming-webhook URL and/or a Teams "Post to a channel when a webhook request is received"
     workflow URL in `SECURITY_ALERT_WEBHOOKS` (comma separated). Alerts at `SECURITY_NOTIFY_MIN_SEVERITY` and above post straight away.
   - **Visibility through vendor MCP servers**: CrowdStrike Falcon (`falcon-mcp`), Splunk, Datadog and others are ready in
     `config/extra-mcp-servers.json` for the security agents; enable, fill in, list only read-only tools in `allow`, run `npm run install-config`.
   - **What matters to you**: list the tools you run in `config/security-stack.json` (used to match CISA known-exploited
     vulnerabilities), your controls in `config/security-baseline.json`, news sources in `config/security-feeds.json`.
   - Every alert becomes a ticket (`[Security high] ...`), Help Desk Triage hands it to the Security Analyst; repeats and
     recoveries are added to the same ticket.

Safety defaults: Microsoft 365, Okta and Google are read-only except the mapped group changes and locking leavers;
emails go only through templates to addresses in HR; nothing is ever deleted; never paste secrets
into tickets. Never share your `.env`.

Not built yet: locked-account resets, and a Kandji connector (Jamf Pro and Intune are supported).
