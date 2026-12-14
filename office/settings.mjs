// Settings for senior IT, used by the office's ⚙️ Settings page (office/public/settings.html).
// Roles (agent .md files), team rules (CLAUDE.md), MCP servers and each agent's access level,
// the guard-rail switches and the AI engine in .env, and write-only keys.
// Every save: backs up the file first (data/settings-backups/), logs who changed what
// (data/settings-audit.jsonl + a comment on the "Settings change log" change record),
// then reinstalls the agents' config (.claude/, .mcp.json) so the next agent run uses it.
// Secret values are never read back: keys show only "set" / "not set".
import { createDeviceStore } from '../mcp/remote/store.mjs';
import { createEntra } from '../mcp/microsoft/entra.mjs';
import { createJsm } from '../mcp/jsm/jsm.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { readEnv, updateEnv, addServer, loadConnections, listTools, pickReadOnly } from '../scripts/connect.mjs';
import { agentAccess, setAccess, toolsForLevel, LEVELS, grants as levelGrants } from '../scripts/access-levels.mjs';
import * as toolApps from '../scripts/tool-apps.mjs';
import { PROVIDERS, providerConfig, parseAgent, listModels, testConnection } from '../scripts/agent-runner.mjs';
import { PROVIDERS as SSO, FIELD_LABELS, ROLES as SSO_ROLES, secretKey, cleanProvider, cleanRoleMap, hashPassword } from './auth.mjs';

// The guard rails and team switches senior IT can change here (all in .env).
export const RULES = [
  { key: 'VIT_SIMULATE', label: 'Simulate connectors', type: 'select', options: ['on', 'off'], group: 'Safety' },
  { key: 'M365_ALLOW_ACCOUNT_DISABLE', label: 'Agents may disable a leaver’s Microsoft 365 account', type: 'bool', group: 'Safety' },
  { key: 'OKTA_ALLOW_ACCOUNT_LOCK', label: 'Agents may lock a leaver’s Okta account', type: 'bool', group: 'Safety' },
  { key: 'VIT_ALLOW_SSO_SETUP', label: 'Agents may set up SSO apps (test app first, senior IT releases)', type: 'bool', group: 'Safety' },
  { key: 'CHANGE_APPROVER', label: 'Who approves change requests', type: 'text', group: 'Approvals' },
  { key: 'SENIOR_IT_EMAIL', label: 'Senior IT email', type: 'text', group: 'Approvals' },
  { key: 'VIT_SSO_RELEASE_APPROVER', label: 'Who releases SSO apps after the test', type: 'text', group: 'Approvals' },
  { key: 'VIT_IDENTITY_PROVIDER', label: 'Identity provider', type: 'select', options: ['microsoft', 'okta', 'okta-microsoft'], group: 'Company' },
  { key: 'VIT_JIRA_COPY', label: 'Copy new tickets to Jira Service Management', type: 'bool', group: 'Jira' },
  { key: 'VIT_JIRA_DEMO', label: 'Copy demos to Jira too (one Jira ticket for each demo)', type: 'bool', group: 'Jira' },
  { key: 'VIT_JIRA_INTAKE', label: 'Work on new requests raised in Jira, and reply to people there', type: 'bool', group: 'Jira' },
  { key: 'VIT_JIRA_INTAKE_PER_HOUR', label: 'Most new Jira requests an hour (20 if empty; the rest wait)', type: 'number', min: 1, group: 'Jira' },
  { key: 'VIT_JIRA_COPY_PROJECT', label: 'Jira project key (IT if empty)', type: 'text', group: 'Jira' },
  { key: 'VIT_COMPANY_DOMAIN', label: 'Company email domain', type: 'text', group: 'Company' },
  { key: 'VIT_NAME_PREFIX', label: 'Name prefix for apps and groups', type: 'text', group: 'Company' },
  { key: 'DOCS_APP', label: 'Docs app the agents search for past fixes and write new IT docs into', type: 'select', options: ['none', 'notion', 'confluence', 'google-drive', 'sharepoint'], group: 'Documentation' },
  { key: 'DOCS_PARENT', label: 'Where the IT folder goes (Confluence space key or page link, Notion page link, Drive folder or SharePoint site link)', type: 'text', group: 'Documentation' },
  { key: 'DOCS_IT_FOLDER', label: 'IT folder name or path (IT Documentation if empty; e.g. IT/Infrastructure)', type: 'text', group: 'Documentation' },
  { key: 'DOCS_FOLDER_LAYOUT', label: 'Inside the IT folder', type: 'select', options: ['by-category', 'flat'], group: 'Documentation' },
  { key: 'SECURITY_NOTIFY_MIN_SEVERITY', label: 'Lowest security alert severity that notifies', type: 'select', options: ['low', 'medium', 'high', 'critical'], group: 'Security' },
  { key: 'VIT_LISTEN_MAX_PARALLEL', label: 'Agents working at the same time', type: 'number', min: 1, group: 'Schedule' },
  { key: 'VIT_JOB_TIMEOUT_MIN', label: 'Stop an agent’s job after (minutes, 0 = no limit)', type: 'number', group: 'Schedule' },
  { key: 'VIT_JOB_MAX_USD', label: 'Most one job may spend (US dollars, 0 = no limit, Claude only)', type: 'number', group: 'Schedule' },
  { key: 'VIT_ASSET_REVIEW_EVERY_HOURS', label: 'Asset review every (hours, 0 = off)', type: 'number', group: 'Schedule' },
  { key: 'VIT_ENDPOINT_REVIEW_EVERY_HOURS', label: 'Endpoint review every (hours, 0 = off)', type: 'number', group: 'Schedule' },
  { key: 'VIT_NETWORK_REVIEW_EVERY_HOURS', label: 'Network review every (hours, 0 = off)', type: 'number', group: 'Schedule' },
  { key: 'VIT_SECURITY_REVIEW_EVERY_HOURS', label: 'Security review every (hours, 0 = off)', type: 'number', group: 'Schedule' },
  { key: 'VIT_LISTEN_INTERVAL_SEC', label: 'Check for new work every (seconds)', type: 'number', min: 5, group: 'Schedule', restart: true },
  { key: 'VIT_WORKFLOW_EVERY_MIN', label: 'Move workflows along every (minutes)', type: 'number', min: 1, group: 'Schedule', restart: true },
  { key: 'VIT_SUPERVISE_EVERY_MIN', label: 'Helpdesk Lead reviews the desk every (minutes)', type: 'number', group: 'Schedule', restart: true },
  { key: 'VIT_SUPERVISE_FULL_EVERY_HOURS', label: 'Helpdesk Lead checks every open ticket every (hours, 0 = off)', type: 'number', group: 'Schedule' },
];
const RULE_KEYS = new Set(RULES.map((r) => r.key));
const AI_KEYS = ['VIT_AI_PROVIDER', 'VIT_AI_MODEL', 'VIT_AI_MODEL_FAST', 'VIT_AI_BASE_URL'];
const SECRET = /(KEY|TOKEN|SECRET|PASSWORD|PRIVATE)/;
const NEVER = new Set(['VIT_ADMIN_PASSWORD_HASH', 'VIT_SESSION_SECRET']); // the admin login and the cookie key are not set from the page
const MODELS = ['inherit', 'haiku', 'sonnet', 'opus'];
const EFFORTS = ['low', 'medium', 'high'];
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const ENV_KEY = /^[A-Z][A-Z0-9_]{1,80}$/;
// keys that sign the agents' AI in, shown in their own group
// names a key you add may not take: they change how the system or the containers run, not what a tool signs in with
const SYSTEM_NAME = /^(NODE_|NPM_|LD_|DYLD_|TS_|OFFICE_|CHAT_|(PATH|HOME|USER|SHELL|PWD|TZ|LANG|TERM|HOSTNAME|TMPDIR|WEBHOOK_SECRET)$)/;
const AI_SECRET = new Set(['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'VIT_AI_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'AZURE_OPENAI_API_KEY']);

// Ready-made MCP servers the Keys page can add with one button. Keys start empty: their boxes appear on the Keys page.
// Connections built into the team's own servers: switched on by a value in .env, then their keys show on the Keys page.
const BUILT_IN_KEYS = {
  jamf: { vendor: 'Jamf Pro (built in)', on: { JAMF_MODE: 'live' }, keys: ['JAMF_URL', 'JAMF_CLIENT_ID', 'JAMF_CLIENT_SECRET'] },
  firstbase: { vendor: 'Firstbase (built in)', on: { FIRSTBASE_MODE: 'live' }, keys: ['FIRSTBASE_API_KEY'] },
  intune: { vendor: 'Microsoft Intune (built in)', on: { INTUNE_MODE: 'live' }, keys: ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET'] },
  unifi: { vendor: 'UniFi (built in)', on: { UNIFI_MODE: 'live' }, keys: ['UNIFI_API_KEY'] },
  meraki: { vendor: 'Cisco Meraki (built in)', on: { MERAKI_MODE: 'live' }, keys: ['MERAKI_API_KEY', 'MERAKI_ORG_ID'] },
  mist: { vendor: 'Juniper Mist (built in)', on: { MIST_MODE: 'live' }, keys: ['MIST_API_TOKEN', 'MIST_ORG_ID'] },
};

// standard servers that can be removed (switched off, back to a Keys tile); the remote-support server stays
const QUICK_BUILT_IN_OF = () => new Set(Object.values(QUICK_SERVERS).map((q) => q.builtIn).filter(Boolean));
// how the Keys page groups the quick adds
const QUICK_GROUPS = { microsoft: 'Identity and access', okta: 'Identity and access', 'google-apps': 'Email and workspace', 'microsoft-365': 'Email and workspace',
  intune: 'Devices', jamf: 'Devices', fleet: 'Devices', iru: 'Devices', addigy: 'Devices', crowdstrike: 'Security', 'microsoft-defender': 'Security', 'jamf-protect': 'Security',
  azure: 'Cloud', 'google-cloud': 'Cloud', jsm: 'Service desk', freshdesk: 'Service desk',
  hibob: 'People and HR', bamboohr: 'People and HR', workday: 'People and HR', firstbase: 'IT assets', oomnitza: 'IT assets', 'atlassian-assets': 'IT assets', confluence: 'Documentation', notion: 'Documentation', github: 'Developer tools', salesforce: 'Business apps', netsuite: 'Business apps', splunk: 'Monitoring and logs', datadog: 'Monitoring and logs', unifi: 'Network', meraki: 'Network', mist: 'Network' };
// each quick add's own web address, for its logo on the Keys page
const QUICK_SITES = { microsoft: 'microsoft.com', intune: 'microsoft.com', jamf: 'jamf.com', fleet: 'fleetdm.com', 'atlassian-assets': 'atlassian.com', confluence: 'atlassian.com', notion: 'notion.so', github: 'github.com', salesforce: 'salesforce.com', netsuite: 'netsuite.com', splunk: 'splunk.com', datadog: 'datadoghq.com', unifi: 'ui.com', meraki: 'meraki.cisco.com', mist: 'mist.com', iru: 'iru.com', addigy: 'addigy.com', azure: 'azure.microsoft.com', jsm: 'atlassian.com', okta: 'okta.com',
  crowdstrike: 'crowdstrike.com', firstbase: 'firstbase.com', 'microsoft-defender': 'microsoft.com', 'jamf-protect': 'jamf.com', 'google-apps': 'workspace.google.com', 'microsoft-365': 'microsoft365.com',
  'google-cloud': 'cloud.google.com', oomnitza: 'oomnitza.com', freshdesk: 'freshdesk.com', hibob: 'hibob.com', bamboohr: 'bamboohr.com', workday: 'workday.com' };
// quick adds that hold documents, and the docs app each one is (DOCS_APP)
const DOCS_QUICK = { confluence: 'confluence', notion: 'notion', 'google-apps': 'google-drive', 'microsoft-365': 'sharepoint' };
export const QUICK_SERVERS = {
  microsoft: { builtIn: 'microsoft', vendor: 'Microsoft Entra',
    about: 'The built-in Entra server: find users and groups and list members, for the Access Manager (and the Helpdesk Lead to look). Group changes only happen after senior IT approves each one. In Entra > App registrations, make an app with a client secret and the Graph application permissions User.Read.All, GroupMember.ReadWrite.All and Group.Create, with admin consent. Keys: tenant ID, client ID and secret.' },
  intune: { builtInKeys: 'intune', vendor: 'Microsoft Intune',
    about: 'The Endpoint Engineer\'s built-in Intune connection, read-only (devices, configuration profiles, compliance, certificates). Only Intune goes live; the rest of Microsoft 365 stays as it is. Give an Entra app the Graph application permissions DeviceManagementManagedDevices.Read.All, DeviceManagementConfiguration.Read.All, DeviceManagementServiceConfig.Read.All and ServiceMessage.Read.All, with admin consent. Keys: tenant ID, client ID and secret (the same app can serve Azure too).' },
  jamf: { builtInKeys: 'jamf', vendor: 'Jamf Pro',
    about: 'The Endpoint Engineer\'s built-in Jamf Pro connection, read-only (Macs, iPhones, iPads, profiles). In Jamf Pro > Settings > API roles and clients, make a role with Read Computers, Read Mobile Devices and Read macOS / iOS Configuration Profiles, then an API client with it. Keys: your Jamf URL (yourcompany.jamfcloud.com), client ID and secret.' },
  azure: { name: 'azure', vendor: 'Microsoft Azure', docs: 'https://learn.microsoft.com/azure/developer/azure-mcp-server/get-started',
    about: 'Microsoft\'s official Azure MCP server, read-only, for the Network and Security roles. Keys come from an Entra app registration with the Reader role on your subscriptions. Needs Node (npx).',
    // signs in with an Entra app registration (service principal)
    command: 'npx -y @azure/mcp@latest server start --read-only', roles: ['network', 'security'], env: { AZURE_MCP_COLLECT_TELEMETRY: 'false' },
    keys: [{ key: 'AZURE_TENANT_ID' }, { key: 'AZURE_CLIENT_ID' }, { key: 'AZURE_CLIENT_SECRET' }] },
  jsm: { builtIn: 'jsm', vendor: 'Jira Service Management',
    about: 'The built-in Jira Service Management server (look up requests, alerts and who is on call). Keys: your site (yourcompany.atlassian.net), the Atlassian account email and an API token from id.atlassian.com.' },
  okta: { name: 'okta', vendor: 'Okta', docs: 'https://github.com/okta/okta-mcp-server',
    about: 'Okta\'s official MCP server with read-only scopes (users, groups, apps, logs), for the Identity role. Create an API Services app with public key / private key sign-in, grant it the .read scopes, and paste the private key on one line. Needs uv (uvx).',
    command: 'uvx okta-mcp-server', roles: ['identity'], env: { OKTA_SCOPES: 'okta.users.read okta.groups.read okta.apps.read okta.logs.read' },
    keys: [{ key: 'OKTA_ORG_URL' }, { key: 'OKTA_CLIENT_ID' }, { key: 'OKTA_KEY_ID' }, { key: 'OKTA_PRIVATE_KEY' }] },
  crowdstrike: { name: 'crowdstrike', vendor: 'CrowdStrike Falcon', docs: 'https://github.com/CrowdStrike/falcon-mcp',
    about: 'CrowdStrike\'s official Falcon MCP server, read-only (detections, incidents, hosts, threat intel), for the Security role. Running commands on hosts is left out. In Falcon > Support and resources > API clients and keys, make a client with Read scopes only. Keys: client ID, secret and your API base URL (for example https://api.crowdstrike.com or https://api.eu-1.crowdstrike.com). Needs uv (uvx).',
    command: 'uvx falcon-mcp --read-only --exclude-tools falcon_execute_rtr_read_only_command', roles: ['security'],
    keys: [{ key: 'FALCON_CLIENT_ID' }, { key: 'FALCON_CLIENT_SECRET' }, { key: 'FALCON_BASE_URL' }] },
  fleet: { name: 'fleet', vendor: 'Fleet', docs: 'https://fleetdm.com/guides/connect-your-ai-tool-to-fleet',
    about: 'Fleet\'s own MCP server (built into Fleet Premium 4.95 and later) for the Endpoint Engineer: hosts, software, vulnerabilities, policies and reports across Macs, Windows, Linux, iPhones and Android. In Fleet make an API-only user with the Observer+ role so it can look but not change anything. Keys: its API token and the address, https://yourfleet.example.com/api/v1/fleet/mcp. Choose read-only tools under Tools.',
    url: '${FLEET_MCP_URL}', roles: ['endpoint'], keys: [{ key: 'FLEET_MCP_TOKEN' }, { key: 'FLEET_MCP_URL' }] },
  iru: { name: 'iru', vendor: 'Iru (Kandji)', docs: 'https://docs.iru.com/en/endpoint/integrations/ai-assistants/iru-mcp.md',
    about: 'Iru\'s own MCP server (formerly Kandji) for the Endpoint Engineer: devices, blueprints, apps and compliance. In Iru > Settings > Access, make an API token with Enable MCP on and only the read (GET) endpoints ticked. Keys: the address, the API key (sk_live:...) and the profile ID from its MCP configuration.',
    url: '${IRU_MCP_URL}', roles: ['endpoint'], headers: { 'X-API-Key': '${IRU_MCP_API_KEY:-}', 'X-MCP-Profile': '${IRU_MCP_PROFILE:-}' },
    keys: [{ key: 'IRU_MCP_URL' }, { key: 'IRU_MCP_API_KEY' }, { key: 'IRU_MCP_PROFILE' }] },
  addigy: { name: 'addigy', vendor: 'Addigy', docs: 'https://support.addigy.com/hc/en-us/articles/53908762546195-Connecting-an-AI-Agent-to-Addigy-with-the-MCP-Server',
    about: 'Addigy\'s own hosted MCP server for the Endpoint Engineer: Macs, iPhones, policies and benchmarks. In Addigy > Account > Integrations, make an API key with view permissions only (e.g. View Devices). Key: that API key.',
    url: 'https://mcp.addigy.com/mcp', roles: ['endpoint'], headers: { 'x-api-key': '${ADDIGY_API_KEY:-}' }, keys: [{ key: 'ADDIGY_API_KEY' }] },
  'atlassian-assets': { name: 'atlassian-assets', vendor: 'Atlassian Assets (JSM)', docs: 'https://support.atlassian.com/atlassian-rovo-mcp-server/docs/supported-tools/',
    about: 'Atlassian\'s official Rovo MCP server, given only its 13 read-only Assets tools (objects, schemas, object types, AQL search), for IT Assets and People & Onboarding. Nothing to paste: sign in once with an Atlassian account that can see Assets (start claude and run /mcp).',
    url: 'https://mcp.atlassian.com/v2/mcp', oauth: true, roles: ['assets', 'people'], allow: ['getAssetsObject', 'getAssetsObjectsById', 'getAssetsObjectSchema', 'getAssetsObjectType', 'getAssetsServiceObjectsById', 'listAssetsObjectSchemas', 'listAssetsObjectTypeAttributes', 'queryAssetsObjects', 'queryAssetsObjectSchemaAttributes', 'queryAssetsObjectsUsingAql', 'queryAssetsObjectTypes', 'queryAssetsReferenceTypes', 'searchAssetsObjects'] },
  confluence: { name: 'confluence', vendor: 'Confluence', docs: 'https://developer.atlassian.com/cloud/rovo-mcp/guides/getting-started/',
    about: 'Atlassian\'s official Rovo MCP server for Confluence. Every agent searches your IT folder there for past fixes and writes each new fix into it (search, read, create and update pages only; nothing is deleted or moved). Nothing to paste: sign in once with an Atlassian account (start claude and run /mcp). Then pick Confluence and the IT folder under Guard rails > Documentation.',
    url: 'https://mcp.atlassian.com/v2/mcp', oauth: true, roles: ['helpdesk', 'identity', 'people', 'assets', 'endpoint', 'network', 'security'],
    allow: ['getAccessibleAtlassianResources', 'atlassianUserInfo', 'listConfluenceSpaces', 'getConfluenceSpace', 'getConfluenceContent', 'listConfluenceContent', 'searchConfluence', 'createConfluenceContent', 'updateConfluenceContent'] }, // Atlassian MCP v2 tool names
  notion: { name: 'notion', vendor: 'Notion', docs: 'https://developers.notion.com/guides/mcp/get-started-with-mcp',
    about: 'Notion\'s own hosted MCP server. Every agent searches your IT folder there for past fixes and writes each new fix into it (search, fetch, create and update pages only; nothing is deleted or moved). Nothing to paste: sign in once with a Notion account and give it the page your IT folder goes under (start claude and run /mcp). Then pick Notion and the IT folder under Guard rails > Documentation.',
    url: 'https://mcp.notion.com/mcp', oauth: true, roles: ['helpdesk', 'identity', 'people', 'assets', 'endpoint', 'network', 'security'],
    allow: ['notion-search', 'notion-fetch', 'notion-create-pages', 'notion-update-page'] },
  github: { name: 'github', vendor: 'GitHub', docs: 'https://github.com/github/github-mcp-server',
    about: 'GitHub\'s official hosted MCP server, read-only, for the Endpoint Engineer and Security: your IT scripts, config repos, issues, pull requests and security alerts. In GitHub > Settings > Developer settings, make a fine-grained personal access token with read-only access to the repos IT uses. Key: that token.',
    url: 'https://api.githubcopilot.com/mcp/readonly', roles: ['endpoint', 'security'], keys: [{ key: 'GITHUB_MCP_TOKEN' }] },
  salesforce: { name: 'salesforce', vendor: 'Salesforce', docs: 'https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/index.html',
    about: 'Salesforce\'s own hosted MCP server, for the Access Manager and Onboarding to look up users, profiles, permission sets and licences. In Setup > MCP Servers, activate the server and copy its Server URL. In External Client App Manager, make an app with OAuth on, callback http://localhost:38000/callback, scopes mcp_api, refresh_token and offline_access, PKCE on. Keys: the Server URL and the Consumer Key (add the Consumer Secret too if the app requires one). Then sign in once: start claude and run /mcp. Choose read-only tools under Tools.',
    url: '${SALESFORCE_MCP_URL}', oauth: true, roles: ['identity', 'people'], oauthClient: { id: 'SALESFORCE_MCP_CLIENT_ID', secret: 'SALESFORCE_MCP_CLIENT_SECRET', port: 38000 },
    keys: [{ key: 'SALESFORCE_MCP_URL' }, { key: 'SALESFORCE_MCP_CLIENT_ID' }] },
  netsuite: { name: 'netsuite', vendor: 'NetSuite', docs: 'https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_0714082142.html',
    about: 'NetSuite\'s own MCP server (the AI Connector Service), for the Access Manager and Onboarding to look up employees, roles and records. Install the MCP Standard Tools SuiteApp and give the IT user a role with the NetSuite AI Connector Service permission. Key: the address, https://<accountid>.suitetalk.api.netsuite.com/services/mcp/v1/suiteapp/com.netsuite.mcpstandardtools. Then sign in once: start claude and run /mcp (an admin may need to enable the integration record). Choose read-only tools under Tools.',
    url: '${NETSUITE_MCP_URL}', oauth: true, roles: ['identity', 'people'], keys: [{ key: 'NETSUITE_MCP_URL' }] },
  splunk: { name: 'splunk', vendor: 'Splunk', docs: 'https://help.splunk.com/en/splunk-enterprise/mcp-server-for-splunk-platform',
    about: 'Splunk\'s own MCP Server app (Splunkbase 7931, Splunk Cloud and Enterprise) for Security and Network: search logs, alerts and saved searches. Install the app, turn off any tools you don\'t want under its Settings > Tools, and make an encrypted token for a read-only role under Settings > Encrypted Tokens. Keys: the token and the MCP address the app shows.',
    url: '${SPLUNK_MCP_URL}', roles: ['security', 'network'], keys: [{ key: 'SPLUNK_MCP_TOKEN' }, { key: 'SPLUNK_MCP_URL' }] },
  datadog: { name: 'datadog', vendor: 'Datadog', docs: 'https://docs.datadoghq.com/mcp_server/setup/?tab=claude',
    about: 'Datadog\'s own hosted MCP server for Security and Network: logs, metrics, monitors and incidents. Key: the address for your site, e.g. https://mcp.datadoghq.com/v1/mcp (US1) or https://mcp.datadoghq.eu/v1/mcp (EU1). Then sign in once with a user that has mcp_read but not mcp_write: start claude and run /mcp.',
    url: '${DATADOG_MCP_URL}', oauth: true, roles: ['security', 'network'], keys: [{ key: 'DATADOG_MCP_URL' }] },
  unifi: { builtInKeys: 'unifi', vendor: 'UniFi',
    about: 'The Network Engineer\'s built-in UniFi connection, read-only (sites, devices, clients, Wi-Fi). Make an API key at unifi.ui.com > Settings > API (Site Manager). For a local console, also set UNIFI_CONSOLE_URL and UNIFI_LOCAL_API_KEY. Key: the API key.' },
  meraki: { builtInKeys: 'meraki', vendor: 'Cisco Meraki',
    about: 'The Network Engineer\'s built-in Meraki connection, read-only (networks, devices, clients, uplinks, Wi-Fi). In the Meraki dashboard, give a read-only admin an API key (My profile > API access). Keys: the API key and your organisation ID.' },
  mist: { builtInKeys: 'mist', vendor: 'Juniper Mist',
    about: 'The Network Engineer\'s built-in Juniper Mist connection, read-only (sites, APs, switches, clients, SLEs). In Mist, make an API token for an Observer role (Organization > Settings > API token). Keys: the token and your org ID (set MIST_HOST if you are not on api.mist.com, e.g. api.eu.mist.com).' },
  firstbase: { builtInKeys: 'firstbase', vendor: 'Firstbase',
    about: 'The built-in Firstbase connection for People & Onboarding: register new starters and leavers and track their equipment orders. Agents never place, change or cancel orders. Key: an API key from Firstbase > Settings > API. Until it is set, Firstbase stays simulated.' },
  'microsoft-defender': { vendor: 'Microsoft Defender (via Sentinel)', docs: 'https://learn.microsoft.com/azure/sentinel/datalake/sentinel-mcp-tools-overview',
    about: 'Microsoft\'s hosted Sentinel MCP servers: triage (Defender XDR and Defender for Endpoint alerts and incidents) and data exploration, for the Security role. Needs Defender XDR or Defender for Endpoint with Microsoft Sentinel in the Defender portal (most tools need the Sentinel data lake), and the Security Reader role. Sign in once with Entra: start claude and run /mcp. Choose read-only tools under Tools.',
    servers: [['defender-triage', 'Microsoft Defender triage (Sentinel)', 'https://sentinel.microsoft.com/mcp/triage'], ['sentinel-data', 'Microsoft Sentinel data exploration', 'https://sentinel.microsoft.com/mcp/data-exploration']], roles: ['security'] },
  'jamf-protect': { name: 'jamf-protect', vendor: 'Jamf Protect', docs: 'https://github.com/Jamf-Concepts/mcp-hub',
    about: 'Jamf\'s open-source MCP Hub (Jamf Concepts, beta), with only its Jamf Protect tools switched on: alerts, enrolled computers and analytics, for the Security role. Its Jamf Pro tools (which can lock or wipe devices) are left off. In Jamf Protect > Administrative > API Clients, make a client with read-only access. Keys: your Protect URL (yourorg.protect.jamfcloud.com), client ID and password. Needs uv (uvx).',
    // pinned to a reviewed commit: it isn't published as a package, and a beta can change
    command: 'uvx --from git+https://github.com/Jamf-Concepts/mcp-hub@eb041c64517739f01db31d00acee2f92b71da30e jamf-mcp --products protect', roles: ['security'],
    keys: [{ key: 'JAMF_PROTECT_URL' }, { key: 'JAMF_PROTECT_CLIENT_ID' }, { key: 'JAMF_PROTECT_PASSWORD' }] },
  'google-apps': { vendor: 'Google Workspace apps (Drive, Calendar, Chat, People)', docs: 'https://developers.google.com/workspace/guides/configure-mcp-servers',
    about: 'Google\'s own hosted MCP servers for Drive, Calendar, Chat and People (directory lookups), for the Helpdesk role. In Google Cloud make an OAuth client (Web application, "Use this client for an AI-powered agent" ticked, redirect URI http://localhost:8765/callback) with the read-only scopes. Keys: its client ID and secret. Then sign in once: start claude and run /mcp. Choose read-only tools under Tools.',
    servers: [['google-drive', 'Google Drive', 'https://drivemcp.googleapis.com/mcp/v1'], ['google-calendar', 'Google Calendar', 'https://calendarmcp.googleapis.com/mcp/v1'],
      ['google-chat', 'Google Chat', 'https://chatmcp.googleapis.com/mcp/v1'], ['google-people', 'Google People (directory)', 'https://people.googleapis.com/mcp/v1']], roles: ['helpdesk'], keys: [{ key: 'GOOGLE_MCP_CLIENT_ID' }, { key: 'GOOGLE_MCP_CLIENT_SECRET' }], oauthClient: { id: 'GOOGLE_MCP_CLIENT_ID', secret: 'GOOGLE_MCP_CLIENT_SECRET', port: 8765 } },
  'microsoft-365': { name: 'microsoft-365', vendor: 'Microsoft 365 apps (Outlook, OneDrive, SharePoint, Teams)', docs: 'https://github.com/Softeria/ms-365-mcp-server',
    about: 'Read-only Microsoft 365 work apps for the Helpdesk role: mail, calendars, OneDrive and SharePoint files, Teams. Use it with Microsoft or with Okta as the identity provider (set Identity provider to okta-microsoft for Okta + Microsoft 365). Make an Entra app registration with the delegated Graph read permissions (Mail.Read, Calendars.Read, Files.Read.All, Sites.Read.All, ChannelMessage.Read.All) and admin consent. Keys: tenant ID, client ID and secret. Then sign in once on the IT machine: npx -y @softeria/ms-365-mcp-server@0.196.0 --org-mode --login. Needs Node (npx).',
    command: 'npx -y @softeria/ms-365-mcp-server@0.196.0 --org-mode --read-only', roles: ['helpdesk'],
    keys: [{ key: 'MS365_MCP_TENANT_ID' }, { key: 'MS365_MCP_CLIENT_ID' }, { key: 'MS365_MCP_CLIENT_SECRET' }] },
  'google-cloud': { vendor: 'Google Cloud', docs: 'https://docs.cloud.google.com/mcp/supported-products',
    about: 'Google\'s managed MCP servers for Cloud Logging, Monitoring, Resource Manager, Compute Engine and Security Command Center, for the Network and Security roles (the Google version of Azure). Keys: a Google OAuth client ID and secret (redirect URI http://localhost:8765/callback; the same client as Google Workspace apps is fine). Then sign in once with a Google account that has Viewer roles: start claude and run /mcp. Choose read-only tools under Tools.',
    servers: [['gcp-logging', 'Google Cloud Logging', 'https://logging.googleapis.com/mcp'], ['gcp-monitoring', 'Google Cloud Monitoring', 'https://monitoring.googleapis.com/mcp'],
      ['gcp-resource-manager', 'Google Cloud Resource Manager', 'https://cloudresourcemanager.googleapis.com/mcp'], ['gcp-compute', 'Google Compute Engine', 'https://compute.googleapis.com/mcp'],
      ['gcp-security-center', 'Google Security Command Center', 'https://securitycenter.googleapis.com/mcp/investigate']], roles: ['network', 'security'], keys: [{ key: 'GOOGLE_MCP_CLIENT_ID' }, { key: 'GOOGLE_MCP_CLIENT_SECRET' }], oauthClient: { id: 'GOOGLE_MCP_CLIENT_ID', secret: 'GOOGLE_MCP_CLIENT_SECRET', port: 8765 } },
  oomnitza: { name: 'oomnitza', vendor: 'Oomnitza', docs: 'https://oomnitza.zendesk.com/hc/en-us/articles/40495862822935-May-2026',
    about: 'Oomnitza\'s own MCP server for asset data and searches, for IT Assets and People & Onboarding. It is in Oomnitza\'s early access programme: ask your Customer Success Manager to join, and they give you the server address and an access token. Keys: the token and the address. Choose read-only tools under Tools.',
    url: '${OOMNITZA_MCP_URL}', roles: ['assets', 'people'], keys: [{ key: 'OOMNITZA_MCP_TOKEN' }, { key: 'OOMNITZA_MCP_URL' }] },
  freshdesk: { name: 'freshdesk', vendor: 'Freshdesk', docs: 'https://github.com/effytech/freshdesk_mcp',
    about: 'A community Freshdesk MCP server (effytech, not made by Freshworks), for the Helpdesk role. Keys: your Freshdesk API key (Profile settings) and domain (yourcompany.freshdesk.com). Needs uv (uvx).',
    command: 'uvx freshdesk-mcp', roles: ['helpdesk'], keys: [{ key: 'FRESHDESK_API_KEY' }, { key: 'FRESHDESK_DOMAIN' }] },
  hibob: { vendor: 'HiBob (Bob)', docs: 'https://apidocs.hibob.com/docs/hibob-mcp-connector',
    about: 'HiBob\'s own hosted Bob MCP server, for People & Onboarding (People Tech checks HR against the identity provider). A Bob admin turns on Bob MCP, and the person signing in needs the Bob MCP permission. Sign in once with your Bob account: start claude and run /mcp. Bob has write tools: choose read-only tools under Tools.',
    servers: [['hibob', 'HiBob (Bob)', 'https://mcp.hibob.com/mcp/public']], roles: ['people'] },
  bamboohr: { name: 'bamboohr', vendor: 'BambooHR', docs: 'https://documentation.bamboohr.com/docs/mcp-server',
    about: 'BambooHR\'s own hosted MCP server (beta), for People & Onboarding. A BambooHR admin turns on the AI Connectors app (Settings > Apps). Make an app in the BambooHR developer portal with the mcp scope and the scopes you need. Key: the address, https://yourcompany.bamboohr.com/api/mcp. Then sign in once: start claude and run /mcp. It has write and delete tools: choose read-only tools under Tools.',
    url: '${BAMBOOHR_MCP_URL}', oauth: true, roles: ['people'], keys: [{ key: 'BAMBOOHR_MCP_URL' }] },
  workday: { name: 'workday', vendor: 'Workday', docs: 'https://doc.workday.com/admin-guide/en-us/workday-ai/agents/external-agents/connect-an-external-agent-with-workday-mcp.html',
    about: 'Workday\'s own MCP server (Agent Gateway), for People & Onboarding. Needs Workday Extend Professional: set up the agent System of Record, register this team as an external agent and give its skills read-only security policies. Key: the address, https://<region>.agent.workday.com/<tenant>/mcp (for example us.agent.workday.com). Then sign in once: start claude and run /mcp. Choose read-only tools under Tools.',
    url: '${WORKDAY_MCP_URL}', oauth: true, roles: ['people'], keys: [{ key: 'WORKDAY_MCP_URL' }] },
};
const QUICK_BUILT_IN = QUICK_BUILT_IN_OF();

export function createSettings({ root, sd = null, now = () => new Date(), install = null, auth = null } = {}) {
  const p = (...x) => path.join(root, ...x);
  // is Claude Code signed in to a Claude account on this computer? (claude auth status; checked at most once a minute)
  let loginSeen = { at: 0, ok: false };
  const claudeLogin = () => {
    if (Date.now() - loginSeen.at < 60e3) return loginSeen.ok;
    const r = spawnSync(process.env.CLAUDE_BIN || 'claude', ['auth', 'status'], { env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '' }, encoding: 'utf8', timeout: 10000 });
    let ok = false; try { ok = !!JSON.parse(r.stdout || '{}').loggedIn; } catch {}
    loginSeen = { at: Date.now(), ok };
    return ok;
  };
  // "Sign in with Claude": runs claude auth login on this computer, which opens the browser at Claude's sign-in page
  // (your company's single sign-on with sso). The office only watches it: the login is stored by Claude Code itself.
  let signIn = { running: false, url: '', error: '', started: 0, child: null };
  // Sign-in MCP servers (Confluence, Notion, Google…): Claude Code keeps their login, the office only asks it how they are
  // (claude mcp get) and can start the browser sign-in (claude mcp login). One state per server, plus a short status cache.
  const mcpLogin = {}, mcpStatus = {};
  const claudeBin = () => process.env.CLAUDE_BIN || 'claude';
  const MCP_STATES = [[/needs auth|not authenticated|authenticat/i, 'signin', 'Needs sign-in'], [/pending approval/i, 'approve', 'Needs approval in Claude Code'],
    [/connected/i, 'ok', 'Signed in and connected'], [/failed/i, 'failed', 'Not reachable'], [/not checked/i, 'unknown', 'Not checked yet']];
  const parseMcpStatus = (text) => {
    const line = (String(text).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').match(/^\s*Status:\s*(.+)$/m) || [])[1] || '';
    const issue = (String(text).match(/^\s*Issue:\s*(.+)$/m) || [])[1] || '';
    const hit = MCP_STATES.find(([re]) => re.test(line)) || [null, 'unknown', line.replace(/^[^\w]+/, '') || 'Unknown'];
    return { state: hit[1], detail: hit[2] + (issue && hit[1] !== 'ok' ? `: ${issue.slice(0, 160)}` : '') };
  };
  const authStatus = () => {
    const r = spawnSync(process.env.CLAUDE_BIN || 'claude', ['auth', 'status'], { env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '' }, encoding: 'utf8', timeout: 10000 });
    if (r.error) return { installed: false, loggedIn: false };
    let j = {}; try { j = JSON.parse(r.stdout || '{}'); } catch {}
    loginSeen = { at: Date.now(), ok: !!j.loggedIn };
    return { installed: true, loggedIn: !!j.loggedIn, account: j.email || j.emailAddress || j.account?.email || '', org: j.orgName || j.organizationName || j.account?.organization || '', method: j.authMethod || '' };
  };
  const files = {
    env: p('.env'),
    envExample: p('.env.example'),
    extras: p('config/extra-mcp-servers.json'),
    connections: p('config/connections.json'),
    agents: p('claude-config/dot-claude/agents'),
    mcp: p('claude-config/mcp.json'),
    rules: p('CLAUDE.md'),
    backups: p('data/settings-backups'),
    audit: p('data/settings-audit.jsonl'),
    state: p('data/settings-state.json'),
    customKeys: p('config/custom-keys.json'),
    toolApps: p('config/tool-apps.json'),
  };
  const read = (f, d = '') => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : d);
  const readJson = (f) => JSON.parse(read(f, '{}'));
  const env = () => readEnv(read(files.env));
  const stamp = () => now().toISOString().replace(/[:.]/g, '-');

  function backup(file) {
    if (!fs.existsSync(file)) return;
    const dest = path.join(files.backups, stamp(), path.relative(root, file));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(file, dest);
    if (file === files.env) try { fs.chmodSync(dest, 0o600); } catch { /* some shares ignore modes */ }
  }
  function write(file, text) {
    backup(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, text, file === files.env ? { mode: 0o600 } : undefined);
    try {
      fs.renameSync(tmp, file);
    } catch (e) {
      // a file bind-mounted on its own (Docker: ./.env, ./CLAUDE.md) can't be replaced, only rewritten
      if (!['EBUSY', 'EXDEV', 'EPERM'].includes(e.code)) throw e;
      fs.writeFileSync(file, text);
      fs.rmSync(tmp, { force: true });
    }
  }
  const writeEnv = (updates) => write(files.env, updateEnv(read(files.env), updates));
  // never save a sign-in setup that would lock senior IT out of Settings
  function saveSso(c) {
    if (c.on) {
      const viaLocal = auth.localAccounts(c).some((a) => a.role === 'senior-it');
      const viaSso = auth.enabledProviders(c).length && (c.defaultRole === 'senior-it' || (c.roleMap || []).some((r) => r.role === 'senior-it'));
      if (!viaLocal && !viaSso) throw new Error('With sign-in on, someone must still reach Settings: add a Local senior IT account, or switch on a provider and map a group to senior IT.');
    }
    backup(path.join(root, 'data', 'sso.json'));
    auth.save(c);
  }

  // who did what: a line in data/settings-audit.jsonl and a comment on one change record
  function record(by, action, detail) {
    const at = now().toISOString();
    fs.mkdirSync(path.dirname(files.audit), { recursive: true });
    fs.appendFileSync(files.audit, JSON.stringify({ at, by, action, detail }) + '\n');
    let ticket = null;
    if (sd) {
      try {
        const st = readJson(files.state);
        ticket = st.changeLog;
        try { if (ticket) sd.getTicket(ticket); } catch { ticket = null; }
        if (!ticket) {
          const t = sd.createTicket({ summary: 'Settings change log (office ⚙️ Settings)', description: 'Every change made on the office Settings page is recorded here by who made it. Values of keys are never written down.', requester: by, assignee: 'senior-it', type: 'change', category: 'change', priority: 'P4', channel: 'settings', meta: { itil: 'change', settings_log: true } });
          sd.updateTicket(t.id, { status: 'closed' });
          ticket = t.id;
          fs.writeFileSync(files.state, JSON.stringify({ ...st, changeLog: ticket }, null, 2));
        }
        sd.addComment(ticket, { body: `${by}: ${detail}`, visibility: 'internal', author: 'settings' });
      } catch { /* the audit file still has it */ }
    }
    return ticket;
  }
  function reinstall() {
    if (install) return install();
    const r = spawnSync(process.execPath, [p('scripts/install-claude-config.mjs')], { cwd: root, env: { ...process.env, ...env() }, encoding: 'utf8', timeout: 60000 });
    return { ok: r.status === 0, output: String(r.stdout || '').trim().split('\n').slice(-8).join('\n') + (r.status ? '\n' + String(r.stderr || '').slice(-400) : '') };
  }
  const done = (by, action, detail, { installAgents = true, restart = false } = {}) => {
    const ticket = record(by, action, detail);
    const inst = installAgents ? reinstall() : null;
    return { ok: true, detail, ticket, installed: inst, restart };
  };

  function agentNames() {
    return fs.existsSync(files.agents) ? fs.readdirSync(files.agents).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort() : [];
  }
  function agentFile(name) {
    if (!NAME.test(String(name)) || !agentNames().includes(name)) throw new Error(`No agent called ${name}`);
    return path.join(files.agents, `${name}.md`);
  }
  // help text for a key: the comment lines just above it in .env.example
  function helpFor(key) {
    const lines = read(files.envExample).split('\n');
    const i = lines.findIndex((l) => l.startsWith(`${key}=`) || l.startsWith(`# ${key}=`));
    const out = [];
    for (let j = i - 1; j >= 0 && /^#/.test(lines[j]) && !/^# ----/.test(lines[j]); j--) out.unshift(lines[j].replace(/^#\s?/, ''));
    return i < 0 ? '' : out.join(' ').slice(0, 400);
  }
  // the Keys page lists only what you need: the AI sign-in, the keys your own MCP servers use, and keys you added
  // keys the MCP servers need. onlyOn (what the Keys page shows): servers that are switched on, or whose key is
  // already saved, so the page starts empty and fills as you switch servers on or add them under Tools.
  function serverKeys(onlyOn = false) {
    const use = {}, e = onlyOn ? env() : {};
    const keysOf = (s) => [...Object.values(s.env || {}), ...Object.values(s.headers || {}), s.url || ''].flatMap((v) => [...String(v).matchAll(/\$\{([A-Z0-9_]+)/g)].map((m) => m[1]));
    for (const [name, s] of Object.entries(readJson(files.extras).servers || {}).filter(([, x]) => !onlyOn || x.enabled || keysOf(x).some((k) => e[k])))
      for (const v of [...Object.values(s.env || {}), ...Object.values(s.headers || {}), s.url || ''])
        for (const m of String(v).matchAll(/\$\{([A-Z0-9_]+)/g)) (use[m[1]] ||= new Set()).add(s.vendor || name);
    if (readJson(files.extras).servers?.remote?.enabled) (use.VIT_DEVICE_ENROL_TOKEN ||= new Set()).add('Remote support (MDM enrolment token)');
    const e2 = env();
    for (const b of Object.values(BUILT_IN_KEYS))
      if (!onlyOn || Object.entries(b.on).every(([k, v]) => e2[k] === v)) for (const k of b.keys) (use[k] ||= new Set()).add(b.vendor);
    return use;
  }
  function keyNames(onlyOn = false) {
    const names = new Set([...AI_SECRET, ...Object.keys(serverKeys(onlyOn)), ...Object.keys(customKeys())]);
    for (const n of NEVER) names.delete(n);
    return [...names].sort();
  }
  function customKeys() { return readJson(files.customKeys, { keys: {} }).keys || {}; }
  // which group a key belongs to on the Keys page, and what uses it
  function keyInfo() {
    const use = serverKeys(), custom = customKeys();
    return (key) => {
      if (AI_SECRET.has(key)) return { group: 'ai', for: 'AI for the agents' };
      if (custom[key]) return { group: 'custom', for: custom[key].note || '' };
      return use[key] ? { group: 'server', for: [...use[key]].join(', ') } : { group: 'custom', for: '' };
    };
  }

  return {
    files,
    customRoles: () => agentNames().map((name) => ({ name, ...parseAgent(read(path.join(files.agents, `${name}.md`))).meta })).filter((m) => String(m.custom) === 'true').map((m) => ({ name: m.name, title: m.title || '', description: m.description || '' })),
    view() {
      const e = env();
      const extras = readJson(files.extras).servers || {};
      const builtIn = Object.keys(readJson(files.mcp).mcpServers || {});
      const agents = agentNames().map((name) => {
        const { meta, body } = parseAgent(read(path.join(files.agents, `${name}.md`)));
        return { name, description: meta.description || '', model: meta.model || 'inherit', effort: meta.effort || '', tools: meta.tools || '', body, custom: String(meta.custom) === 'true', title: meta.title || '' };
      });
      const servers = [
        ...builtIn.map((name) => ({ name, vendor: 'Built in', builtIn: true, enabled: true, access: {} })),
        // Microsoft Entra and JSM only show here once added from their Keys tile; Remove sends them back there
        ...Object.entries(extras).filter(([name, s]) => s.added || s.enabled || !QUICK_BUILT_IN.has(name)).map(([name, s]) => ({
          name, vendor: s.vendor || name, docs: s.docs || '', enabled: !!s.enabled, builtIn: false, removable: !!s.added || QUICK_BUILT_IN.has(name),
          where: s.url ? s.url : [s.command, ...(s.args || [])].filter(Boolean).join(' '),
          access: agentAccess(s), levels: !!s.access,
          tools: s.access ? Object.fromEntries(LEVELS.map((l) => [l, s.tools?.[l] === '*' ? '*' : (s.tools?.[l] || []).length])) : { viewer: s.allow === '*' ? '*' : (s.allow || []).length },
          keys: [...new Set([...Object.values(s.env || {}), ...Object.values(s.headers || {}), s.url || ''].flatMap((v) => [...String(v).matchAll(/\$\{([A-Z0-9_]+)/g)].map((m) => m[1])))].map((k) => ({ key: k, set: !!e[k] })),
          auth: s.auth || '',
        })),
      ];
      const rules = RULES.map((r) => ({ ...r, value: e[r.key] ?? '', help: helpFor(r.key) }));
      let aiProblem = '';
      try { providerConfig(e); } catch (err) { aiProblem = err.message; }
      const ai = { provider: e.VIT_AI_PROVIDER || 'claude', model: e.VIT_AI_MODEL || '', modelFast: e.VIT_AI_MODEL_FAST || '', baseUrl: e.VIT_AI_BASE_URL || '', keySet: !!e.VIT_AI_API_KEY, claudeSignedIn: !!(e.CLAUDE_CODE_OAUTH_TOKEN || e.ANTHROPIC_API_KEY || e.CLAUDE_CODE_USE_BEDROCK === '1') || claudeLogin(), claudeMode: e.CLAUDE_CODE_OAUTH_TOKEN ? 'token' : e.ANTHROPIC_API_KEY ? 'api' : 'login', claudeTokenSet: !!e.CLAUDE_CODE_OAUTH_TOKEN, claudeApiKeySet: !!e.ANTHROPIC_API_KEY, providers: ['claude', ...Object.keys(PROVIDERS)], names: { claude: 'Claude (Claude Code)', ...Object.fromEntries(Object.entries(PROVIDERS).map(([id, x]) => [id, x.name])) }, problem: aiProblem };
      const info = keyInfo();
      const keys = keyNames(true).map((key) => ({ key, set: !!e[key], help: helpFor(key), ...info(key) }));
      const roles = loadConnections(root).roles.filter((r) => r.id !== 'dispatcher').map((r) => ({ id: r.id, name: r.name, agents: r.agents }));
      const ta = toolApps.loadToolApps(root);
      // every server the agents can use: the built-in ones and the ones you switched on, each with its tools, apps and sizes
      const splittable = [...builtIn, ...Object.keys(extras).filter((n) => extras[n].enabled || ta.servers[n] || toolApps.loadCatalog(root, n).length)];
      const fromLevels = levelGrants(extras);
      const lines = Object.fromEntries(agents.map((a) => [a.name, [a.tools, ...(fromLevels[a.name] || [])].filter(Boolean).join(', ')]));
      const BUILT_IN_NAMES = { ms365: 'Microsoft 365', servicedesk: 'Service desk (built in)', integrations: 'HR, Firstbase and identity (built in)', network: 'Network checks (built in)', security: 'Security checks (built in)' };
      const appServers = toolApps.overview(root, ta, agents.map((a) => a.name), splittable, { lines }).map((x) => ({ ...x, builtIn: builtIn.includes(x.name), vendor: BUILT_IN_NAMES[x.name] || extras[x.name]?.vendor || x.name, enabled: builtIn.includes(x.name) || !!extras[x.name]?.enabled })).filter((x) => x.name !== 'ms365' || !/^(off|false|no)$/i.test(String(e.VIT_MS365_SERVER || '').trim())); // Microsoft 365 left out (VIT_MS365_SERVER=off): don't list it
      // added servers on the Keys page (they leave the quick-add tiles once added): keys still missing, and whether they sign in through the browser
      const addedServers = Object.entries(extras).filter(([name, s]) => s.added && (s.enabled || s.url)).map(([name, s]) => ({
        name, vendor: s.vendor || name, docs: s.docs || '', oauth: !!s.url && /oauth|sso/i.test(s.auth || ''), url: s.url || '',
        group: QUICK_GROUPS[name] || QUICK_GROUPS[Object.keys(QUICK_SERVERS).find((id) => (QUICK_SERVERS[id].servers || []).some((x) => x[0] === name))] || 'Other',
        needs: [...new Set([...Object.values(s.env || {}), ...Object.values(s.headers || {}), s.url || '', s.oauth?.clientId || ''].flatMap((v) => [...String(v).matchAll(/\$\{([A-Z0-9_]+)/g)].map((m) => m[1])))].filter((k) => !e[k]),
        tools: (s.allow === '*' ? 1 : (s.allow || []).length) || Object.values(s.tools || {}).reduce((n, l) => n + (l === '*' ? 1 : (l || []).length), 0),
      }));
      const toolAppsView = { groups: Object.entries(ta.groups).map(([id, g]) => ({ id, name: g.name || id, agents: g.agents || [] })), servers: appServers };
      // a quick add stays on the list until it is added AND its keys are filled in (added but left empty = "finish setup")
      const added = (id, q) => (q.builtIn ? !!extras[q.builtIn]?.enabled : q.builtInKeys ? Object.entries(BUILT_IN_KEYS[q.builtInKeys].on).every(([k, v]) => e[k] === v) : q.servers ? !!extras[q.servers[0][0]] : !!extras[id]);
      // built-in servers (Entra, Jira) take their keys from their own env, like MS_CLIENT_ID: "${MS_CLIENT_ID:-}"
      const envKeys = (srv) => Object.values(srv?.env || {}).flatMap((v) => [...String(v).matchAll(/\$\{([A-Z0-9_]+)/g)].map((m) => m[1]));
      const needs = (q) => (q.builtIn ? envKeys(extras[q.builtIn]) : q.builtInKeys ? BUILT_IN_KEYS[q.builtInKeys].keys : (q.keys || []).map((k) => k.key)).filter((k) => !e[k]);
      const quick = Object.entries(QUICK_SERVERS).filter(([id, q]) => !added(id, q) || needs(q).length)
        .map(([id, q]) => ({ id, vendor: q.vendor, about: q.about, site: QUICK_SITES[id] || '', group: QUICK_GROUPS[id] || 'Other', pending: added(id, q), needs: added(id, q) ? needs(q) : [] }));
      return { quick, added: addedServers, toolApps: toolAppsView, agents, servers, rules, ai, keys, roles, deviceEnrolSet: (e.VIT_DEVICE_ENROL_TOKEN || '').length >= 16, devicePublicUrl: e.VIT_PUBLIC_URL || '', deviceMacApp: fs.existsSync(p('device-helper/dist/IT-Support-Helper.zip')),
        devices: Object.values(readJson(p('data/devices.json')).devices || {}).map((d) => ({ name: d.name, user: d.user, platform: d.platform, last_seen: d.last_seen, version: d.helper_version })), teamRules: read(files.rules), levels: ['none', ...LEVELS], models: MODELS, efforts: EFFORTS, sso: this.ssoView(), chat: this.chatView() };
    },

    saveAgent(name, { description, model, effort, body }, by) {
      const f = agentFile(name);
      const text = read(f);
      const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
      if (!m) throw new Error(`${name}.md has no header`);
      if (model && !MODELS.includes(model)) throw new Error('Model must be ' + MODELS.join(', '));
      if (effort && !EFFORTS.includes(effort)) throw new Error('Effort must be ' + EFFORTS.join(', '));
      if (typeof body !== 'string' || body.trim().length < 20) throw new Error('The role instructions look empty');
      let head = m[1];
      const setLine = (k, v) => { const re = new RegExp(`^${k}:.*$`, 'm'); const line = `${k}: ${v}`; head = re.test(head) ? head.replace(re, line) : `${head}\n${line}`; };
      if (description !== undefined) setLine('description', String(description).replace(/\s*\n\s*/g, ' ').trim());
      if (model) setLine('model', model);
      if (effort) setLine('effort', effort);
      write(f, `---\n${head}\n---\n\n${body.replace(/^\s+/, '').replace(/\s*$/, '\n')}`);
      return done(by, 'role', `updated the ${name} role`);
    },

    // a role of your own: a new agent file (custom: true). Triage learns about it at install, Access gives it tools.
    addRole({ name, title, description, model = 'sonnet', effort = 'medium', body } = {}, by) {
      name = String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      if (!NAME.test(name)) throw new Error('Give the role a short name, like facilities-coordinator');
      if (agentNames().includes(name) || name === 'main') throw new Error(`There is already a role called ${name}`);
      const desc = String(description || '').replace(/\s*\n\s*/g, ' ').trim();
      if (desc.length < 10) throw new Error('Say in a line what this role does: Triage uses it to send it work');
      if (!MODELS.includes(model)) throw new Error('Model must be ' + MODELS.join(', '));
      if (effort && !EFFORTS.includes(effort)) throw new Error('Effort must be ' + EFFORTS.join(', '));
      if (typeof body !== 'string' || body.trim().length < 20) throw new Error('Write the role\'s instructions: how it works a ticket, what it may and may not do');
      const t = String(title || '').replace(/[\n\r:]/g, ' ').trim().slice(0, 80);
      const head = [`name: ${name}`, `description: ${desc}`, ...(t ? [`title: ${t}`] : []), 'tools: Read, Grep, Glob, mcp__servicedesk__*', `model: ${model}`, ...(effort ? [`effort: ${effort}`] : []), 'custom: true'].join('\n');
      write(path.join(files.agents, `${name}.md`), `---\n${head}\n---\n\n${body.replace(/^\s+/, '').replace(/\s*$/, '\n')}`);
      this.syncRolesTable(name, `${t ? `${t}: ` : ''}${desc} (custom)`);
      return done(by, 'role', `added the custom role ${name}${t ? ` (${t})` : ''}`);
    },
    removeRole(name, by) {
      const f = agentFile(name);
      if (!/^custom:\s*true\s*$/m.test(read(f).split('\n---')[0])) throw new Error(`${name} is one of the standard roles, so it can't be removed. You can edit it.`);
      backup(f);
      fs.rmSync(f);
      this.syncRolesTable(name, null);
      return done(by, 'role', `removed the custom role ${name}`);
    },

    // keeps the Roles table in the team rules (CLAUDE.md) in step with custom roles: a row added, or removed (desc null)
    syncRolesTable(name, desc) {
      const lines = read(files.rules).split('\n');
      const kept = lines.filter((l) => !l.startsWith(`| ${name} |`));
      if (desc) {
        const last = kept.map((l, i) => [l, i]).filter(([l]) => /^\| [a-z0-9-]+ \|/.test(l)).pop();
        if (!last) return;
        kept.splice(last[1] + 1, 0, `| ${name} | ${desc.replace(/\|/g, '/')} | Live |`);
      }
      write(files.rules, kept.join('\n'));
    },

    saveTeamRules(text, by) {
      if (typeof text !== 'string' || text.trim().length < 50) throw new Error('The team rules look empty');
      write(files.rules, text.replace(/\s*$/, '\n'));
      return done(by, 'rules', 'updated the team rules (CLAUDE.md)');
    },

    setServerEnabled(name, enabled, by) {
      const x = readJson(files.extras);
      if (!x.servers?.[name]) throw new Error(`No MCP server called ${name}`);
      x.servers[name].enabled = !!enabled;
      write(files.extras, JSON.stringify(x, null, 2) + '\n');
      return done(by, 'mcp', `${enabled ? 'switched on' : 'switched off'} the ${name} MCP server`);
    },

    setAccess(server, agent, level, by) {
      const x = readJson(files.extras);
      const note = setAccess(x, server, agent, level, agentNames());
      write(files.extras, JSON.stringify(x, null, 2) + '\n');
      const r = done(by, 'access', `${agent} → ${level} on ${server}`);
      const none = level !== 'none' && !toolsForLevel(x.servers[server], level).length;
      return { ...r, note: none ? `${agent} still has no tools on ${server}: choose them under Tools > ${server} > Choose tools.` : note };
    },

    addServer(a, by, fixedEnv = null) {
      const ctx = loadConnections(root);
      const keys = (a.keys || []).filter((k) => k && ENV_KEY.test(String(k.key || '').toUpperCase()));
      const res = addServer({ ...a, env: fixedEnv || undefined, keys: keys.map((k) => ({ ...k, secret: true })) }, ctx);
      res.extras.servers[res.name].added = 'by you (office Settings)';
      write(files.extras, JSON.stringify(res.extras, null, 2) + '\n');
      write(files.connections, JSON.stringify({ ...readJson(files.connections), roles: res.roles }, null, 2) + '\n');
      if (Object.keys(res.envUpdates).length) writeEnv(res.envUpdates);
      const r = done(by, 'mcp', `added the ${res.name} MCP server for ${(a.roles || []).join(', ')}${keys.length ? ` (keys: ${keys.map((k) => k.key).join(', ')})` : ''}`);
      // look up its tools straight away, so Access can show its apps and sizes (a server that needs a sign-in first is listed later)
      this.refreshToolCatalog(res.name).catch(() => {});
      return { ...r, name: res.name, note: 'Its agents get no tools until you choose them: Tools > ' + res.name + ' > Choose tools.' };
    },

    addQuickServer(id, by) {
      const q = QUICK_SERVERS[id];
      if (!q) throw new Error('Unknown server');
      if (q.builtIn) return this.setServerEnabled(q.builtIn, true, by); // ships with the app: just switch it on
      if (q.builtInKeys) { // built into the team's own servers: switch it to live; it stays simulated until its keys are set
        const b = BUILT_IN_KEYS[q.builtInKeys];
        writeEnv(b.on);
        return done(by, 'mcp', `switched on ${b.vendor}`, { installAgents: false });
      }
      const roles = loadConnections(root).roles.map((r) => r.id);
      if (q.servers) { // a family of hosted servers that sign in through the browser (OAuth), added together
        let last;
        for (const [name, vendor, url] of q.servers) last = this.addServer({ name, vendor, url, oauth: true, keys: q.keys, oauthClient: q.oauthClient, docs: q.docs, roles: q.roles.filter((r) => roles.includes(r)) }, by);
        return { ...last, detail: `added ${q.vendor}`, note: 'Sign in once: start claude and run /mcp. Then choose their tools under Tools.' };
      }
      const added = this.addServer({ ...q, roles: q.roles.filter((r) => roles.includes(r)) }, by, q.env); // fixed settings come only from here, never from the page
      if (QUICK_GROUPS[id] === 'Documentation') { // a docs app: it becomes where fixes are written, unless another one already is
        if ((env().DOCS_APP || 'none') === 'none') writeEnv({ DOCS_APP: id });
        return { ...added, note: `Sign in once: start claude and run /mcp. Then choose where the IT folder goes under Guard rails > Documentation.` };
      }
      return added;
    },

    // undo a quick add that won't be used: built-in ones are switched back off, added servers are removed
    removeQuickServer(id, by) {
      const q = QUICK_SERVERS[id];
      if (!q) throw new Error('Unknown server');
      if (q.builtIn) return this.setServerEnabled(q.builtIn, false, by);
      if (q.builtInKeys) {
        const b = BUILT_IN_KEYS[q.builtInKeys];
        writeEnv(Object.fromEntries(Object.keys(b.on).map((k) => [k, ''])));
        return done(by, 'mcp', `switched off ${b.vendor}`, { installAgents: false });
      }
      const extras = readJson(files.extras).servers || {};
      const names = (q.servers ? q.servers.map(([n]) => n) : [q.name || id]).filter((n) => extras[n]?.added);
      if (!names.length) throw new Error(`${q.vendor} isn't added`);
      let last; for (const n of names) last = this.removeServer(n, by);
      return { ...last, detail: `removed ${q.vendor}` };
    },

    // ask the server itself what it can do, with the level each tool has now (or a safe suggestion the first time)
    async serverTools(name) {
      const s = readJson(files.extras).servers?.[name];
      if (!s) throw new Error(`No MCP server called ${name}`);
      let found, builtIn = false;
      try { found = await listTools(s, env(), { cwd: root }); }
      catch (e) {
        // a hosted server that signs in through the browser keeps its login in Claude Code, so the office can't ask it itself.
        // Its quick add came with its tool list (reads and writes): show that, plus anything already chosen, so tools can be picked now.
        const quick = Object.values(QUICK_SERVERS).find((q) => q.name === name || (q.servers || []).some((x) => x[0] === name));
        const known = [...new Set([...(quick?.allow || []), ...(Array.isArray(s.allow) ? s.allow : []), ...LEVELS.flatMap((l) => (Array.isArray(s.tools?.[l]) ? s.tools[l] : []))])];
        if (!(s.url && known.length)) throw new Error(`${name} didn't answer (${String(e.message).slice(0, 160)}). Check its command or address and its key${s.auth && /oauth|sso/i.test(s.auth) ? '; it also needs a browser sign-in first' : ''}.`);
        found = known.map((n) => ({ name: n, description: 'From its built-in tool list (the office can\'t ask this server itself; the agents use Claude Code\'s sign-in).' }));
        builtIn = true;
      }
      if (!builtIn) try { toolApps.saveCatalog(root, name, found, s.url || [s.command, ...(s.args || [])].join(' ')); } catch { /* sizes are a nice-to-have */ }
      const now = s.access ? (s.tools || {}) : { viewer: s.allow || [] };
      const chosen = LEVELS.some((l) => now[l] === '*' || (now[l] || []).length);
      const safe = pickReadOnly(found);
      const level = (t) => (chosen ? LEVELS.find((l) => now[l] === '*' || (now[l] || []).includes(t.name)) || 'none' : safe.includes(t.name) ? 'viewer' : 'none');
      return { ok: true, name, suggested: !chosen, builtIn, tools: found.map((t) => ({ name: t.name, description: String(t.description || '').slice(0, 200), level: level(t), reads: safe.includes(t.name) })) };
    },
    // tools: { toolName: 'viewer' | 'editor' | 'lead' | 'none' }, the lowest level that gets the tool
    setServerTools(name, tools, by) {
      const x = readJson(files.extras);
      const s = x.servers?.[name];
      if (!s) throw new Error(`No MCP server called ${name}`);
      const out = { viewer: [], editor: [], lead: [] };
      for (const [t, l] of Object.entries(tools || {})) {
        if (!/^[\w.:/-]{1,128}$/.test(t)) throw new Error(`Odd tool name: ${t.slice(0, 40)}`);
        if (l !== 'none' && !LEVELS.includes(l)) throw new Error(`Level must be ${LEVELS.join(', ')} or none`);
        if (l !== 'none') out[l].push(t);
      }
      if (!s.access) { s.access = agentAccess(s); delete s.agents; delete s.allow; }
      s.tools = out;
      write(files.extras, JSON.stringify(x, null, 2) + '\n');
      return done(by, 'mcp', `${name} tools: ${LEVELS.map((l) => `${l} ${out[l].length}`).join(', ')}`);
    },

    // ---- apps within a server, and the role groups that may use them (config/tool-apps.json) ----
    saveToolGroup({ id, name, agents }, by) {
      const cfg = toolApps.loadToolApps(root);
      const gid = toolApps.setGroup(cfg, id, { name, agents }, agentNames());
      write(files.toolApps, JSON.stringify(cfg, null, 2) + '\n');
      return done(by, 'access', `role group ${cfg.groups[gid].name}: ${cfg.groups[gid].agents.join(', ') || 'nobody yet'}`);
    },
    removeToolGroup(id, by) {
      const cfg = toolApps.loadToolApps(root);
      const name = cfg.groups[id]?.name || id;
      toolApps.removeGroup(cfg, id);
      write(files.toolApps, JSON.stringify(cfg, null, 2) + '\n');
      return done(by, 'access', `removed the role group ${name}`);
    },
    setToolGrant({ server, group, app, on }, by) {
      const cfg = toolApps.loadToolApps(root);
      const apps = toolApps.groupIntoApps(toolApps.loadCatalog(root, server));
      if (!apps.length) throw new Error(`List ${server}'s tools first`);
      toolApps.setGrant(cfg, server, group, app, !!on, apps.map((a) => a.id));
      write(files.toolApps, JSON.stringify(cfg, null, 2) + '\n');
      const appName = (apps.find((a) => a.id === app) || {}).name || app;
      return done(by, 'access', `${cfg.groups[group].name} ${on ? 'may now use' : 'no longer uses'} ${appName} on ${server === 'ms365' ? 'Microsoft 365' : server}`);
    },
    setToolAppsManaged({ server, on }, by) {
      const cfg = toolApps.loadToolApps(root);
      if (on && !toolApps.loadCatalog(root, server).length) throw new Error(`List ${server}'s tools first`);
      toolApps.setManaged(cfg, server, !!on);
      write(files.toolApps, JSON.stringify(cfg, null, 2) + '\n');
      return { ...done(by, 'access', `${on ? 'split' : 'stopped splitting'} ${server} into apps`),
        note: on ? 'Agents now get only the apps you tick for their groups on this server.' : 'Agents get this server\'s tools from their role files and Access levels again.' };
    },
    // ask the server for its tools and remember their names and sizes
    async refreshToolCatalog(server, by) {
      const def = readJson(files.mcp).mcpServers?.[server] || readJson(files.extras).servers?.[server];
      if (!def) throw new Error(`No MCP server called ${server}`);
      let found;
      try { found = await listTools(def, env(), { cwd: root, timeoutMs: 90000 }); }
      catch (e) {
        // a hosted server that signs in through the browser: the login lives in Claude Code, so the office can't ask it. Its quick add
        // came with a list of its tools; show those so they can be chosen now, and look again once it is signed in.
        const allow = Array.isArray(def.allow) ? def.allow : [];
        if (def.url && allow.length && /oauth|sso|auth/i.test(`${def.auth || ''} ${e.message}`)) {
          const tools = toolApps.saveCatalog(root, server, allow.map((name) => ({ name, description: 'From its built-in tool list; the office could not reach the server itself.' })), 'built-in list');
          if (toolApps.loadToolApps(root).servers[server]) return done(by, 'access', `listed ${tools.length} tools on ${server} from its built-in list`);
          return { ok: true, detail: `${server} signs in through the browser, so the office can't ask it directly: showing its ${tools.length} built-in tools. Sign in under API keys & MCP servers to check them live.` };
        }
        throw new Error(`${server} didn't answer (${String(e.message).slice(0, 160)}). Check its command or address and its key.`);
      }
      const tools = toolApps.saveCatalog(root, server, found, def.url || [def.command, ...(def.args || [])].join(' '));
      // only a server already split into apps needs the agents reinstalled; for the rest this is just a look
      if (toolApps.loadToolApps(root).servers[server]) return done(by, 'access', `listed ${tools.length} tools on ${server}`);
      return { ok: true, detail: `listed ${tools.length} tools on ${server}` };
    },

    removeServer(name, by) {
      const x = readJson(files.extras);
      const s = x.servers?.[name];
      if (!s) throw new Error(`No MCP server called ${name}`);
      // a standard server with a quick add (Microsoft Entra, JSM): Remove switches it off and puts its tile back on Keys
      if (!s.added && QUICK_BUILT_IN.has(name)) return this.setServerEnabled(name, false, by);
      if (!s.added) throw new Error(`${name} is one of the standard servers: switch it off instead`);
      delete x.servers[name];
      write(files.extras, JSON.stringify(x, null, 2) + '\n');
      const c = readJson(files.connections);
      c.roles = (c.roles || []).map((r) => ({ ...r, connections: (r.connections || []).filter((k) => k.mcp !== name) }));
      write(files.connections, JSON.stringify(c, null, 2) + '\n');
      return done(by, 'mcp', `removed the ${name} MCP server`);
    },

    setRule(key, value, by) {
      const r = RULES.find((x) => x.key === key);
      if (!r || !RULE_KEYS.has(key)) throw new Error(`${key} can't be changed here`);
      let v = String(value ?? '').trim();
      if (r.type === 'bool') v = v === 'true' || v === 'on' ? 'true' : 'false';
      if (r.type === 'select' && !r.options.includes(v)) throw new Error(`${r.label}: pick one of ${r.options.join(', ')}`);
      if (r.type === 'number' && !/^\d{1,6}$/.test(v)) throw new Error(`${r.label} must be a whole number`);
      if (r.min && Number(v) < r.min) throw new Error(`${r.label}: ${r.min} or more`);
      if (v.length > 200 || /[\n\r]/.test(v)) throw new Error('That value is too long');
      writeEnv({ [key]: v });
      return done(by, 'rule', `${key} = ${v}`, { installAgents: key === 'VIT_IDENTITY_PROVIDER', restart: !!r.restart });
    },

    // The engine as the form has it, for the model list, the test and saving. The API key the form left empty is the
    // saved one, but only when it was saved for this provider: another provider's key would only fail.
    aiEnv({ provider, model = '', modelFast = '', baseUrl = '', apiKey = '', claudeMode = 'token' } = {}) {
      const ids = ['claude', ...Object.keys(PROVIDERS)];
      if (!ids.includes(provider)) throw new Error('Provider must be one of ' + ids.join(', '));
      for (const v of [model, modelFast, baseUrl]) if (String(v).length > 300 || /[\n\r]/.test(String(v))) throw new Error('That value is too long');
      if (String(apiKey).length > 8000 || /[\n\r]/.test(String(apiKey))) throw new Error('Paste the key on one line');
      if (baseUrl && !/^https?:\/\/[^\s]+$/.test(baseUrl)) throw new Error('The base URL must start with http:// or https://');
      const e = env(), saved = e.VIT_AI_PROVIDER || 'claude', typed = String(apiKey).trim();
      // Claude signs in Claude Code: a subscription token (claude setup-token) or an Anthropic API key, one or the other
      if (provider === 'claude' && claudeMode === 'login') return { ...e, VIT_AI_PROVIDER: 'claude', CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '', claudeMode };
      if (provider === 'claude') return { ...e, VIT_AI_PROVIDER: 'claude', ...(typed ? (claudeMode === 'api' ? { ANTHROPIC_API_KEY: typed, CLAUDE_CODE_OAUTH_TOKEN: '' } : { CLAUDE_CODE_OAUTH_TOKEN: typed, ANTHROPIC_API_KEY: '' }) : {}), claudeMode };
      const key = typed || (saved === provider || saved === 'claude' ? e.VIT_AI_API_KEY || '' : '');
      return { ...e, VIT_AI_PROVIDER: provider, VIT_AI_MODEL: String(model).trim(), VIT_AI_MODEL_FAST: String(modelFast).trim(), VIT_AI_BASE_URL: String(baseUrl).trim(), VIT_AI_API_KEY: key };
    },

    async aiModels(form) {
      return { models: await listModels(this.aiEnv(form)) };
    },

    // Starts Claude's own sign-in on this computer. sso: sign in through the company's identity provider; email: fills
    // in the address on the sign-in page. Gives back the sign-in link too, in case the browser doesn't open by itself.
    claudeSignIn({ sso = false, email = '' } = {}, by = 'settings') {
      email = String(email || '').trim();
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('That email address doesn\'t look right.');
      if (signIn.running && Date.now() - signIn.started < 5 * 60e3) return this.claudeSignInStatus();
      const args = ['auth', 'login', '--claudeai', ...(sso ? ['--sso'] : []), ...(email ? ['--email', email] : [])];
      signIn = { running: true, url: '', error: '', started: Date.now(), child: null };
      let c;
      try { c = spawn(process.env.CLAUDE_BIN || 'claude', args, { env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5 * 60e3 }); }
      catch (err) { signIn.running = false; throw new Error(`Couldn't start Claude Code: ${err.message}`); }
      signIn.child = c;
      let out = '';
      const seen = (d) => { out = (out + d).slice(-4000); const m = out.match(/https:\/\/[^\s"'<>]*(claude\.ai|anthropic\.com)[^\s"'<>]*/); if (m) signIn.url = m[0]; };
      c.stdout.on('data', seen); c.stderr.on('data', seen);
      c.on('error', (err) => { signIn.running = false; signIn.error = /ENOENT/.test(err.message) ? 'Claude Code isn\'t installed on this computer. Install it (npm install -g @anthropic-ai/claude-code), or use a token instead.' : err.message; });
      c.on('close', (status) => {
        signIn.running = false; signIn.child = null; loginSeen.at = 0;
        if (status && !signIn.error) signIn.error = out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' ').slice(0, 200) || 'The sign-in was closed before it finished.';
      });
      try { fs.mkdirSync(path.dirname(files.audit), { recursive: true }); fs.appendFileSync(files.audit, JSON.stringify({ at: now().toISOString(), by, action: 'ai', detail: `Claude sign-in started on this computer${sso ? ' (single sign-on)' : ''}` }) + '\n'); } catch {}
      return { ...this.claudeSignInStatus(), started: true };
    },
    // Signs this computer out of its Claude account (claude auth logout). A saved token or API key is not touched.
    claudeSignOut(by = 'settings') {
      if (signIn.child) { try { signIn.child.kill(); } catch {} }
      signIn = { running: false, url: '', error: '', started: 0, child: null };
      const r = spawnSync(process.env.CLAUDE_BIN || 'claude', ['auth', 'logout'], { env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '' }, encoding: 'utf8', timeout: 20000 });
      if (r.error) throw new Error(/ENOENT/.test(r.error.message) ? 'Claude Code isn\'t installed on this computer.' : r.error.message);
      loginSeen.at = 0;
      try { fs.mkdirSync(path.dirname(files.audit), { recursive: true }); fs.appendFileSync(files.audit, JSON.stringify({ at: now().toISOString(), by, action: 'ai', detail: 'Claude account signed out on this computer' }) + '\n'); } catch {}
      const s = this.claudeSignInStatus();
      if (s.loggedIn) throw new Error('Claude Code is still signed in. Try again, or run claude auth logout in a terminal.');
      return { ...s, signedOut: true };
    },
    claudeSignInStatus() {
      const s = authStatus();
      if (s.loggedIn && signIn.child) { try { signIn.child.kill(); } catch {} }
      return { running: signIn.running && !s.loggedIn, url: signIn.url, error: s.loggedIn ? '' : signIn.error, ...s };
    },

    // How a sign-in MCP server is doing, as Claude Code sees it (claude mcp get): signed in, needs sign-in, pending approval…
    // Cached for a minute; force looks again. Only servers added in Settings (or by hand) are asked about.
    async mcpSignInStatus(name, { force = false } = {}) {
      name = String(name || '');
      const def = readJson(files.extras).servers?.[name];
      if (!def || !def.added) throw new Error(`No added MCP server called ${name}`);
      const l = mcpLogin[name] || {};
      const running = !!l.running && Date.now() - l.started < 5 * 60e3;
      const c = mcpStatus[name];
      let st = c && !force && Date.now() - c.at < 60e3 ? c : null;
      if (!st) {
        st = await new Promise((resolve) => {
          let out = '';
          let p;
          try { p = spawn(claudeBin(), ['mcp', 'get', name], { cwd: root, env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 40000 }); }
          catch (err) { return resolve({ state: 'unknown', detail: err.message }); }
          p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
          p.on('error', (err) => resolve(/ENOENT/.test(err.message) ? { state: 'unknown', detail: 'Claude Code isn\'t installed on this computer.', installed: false } : { state: 'unknown', detail: err.message }));
          p.on('close', () => resolve(/No MCP server named/i.test(out) ? { state: 'missing', detail: 'Not installed in Claude Code yet: run npm run install-config (or restart the office).' } : parseMcpStatus(out)));
        });
        st = { ...st, at: Date.now() };
        mcpStatus[name] = st;
      }
      return { name, state: st.state, detail: st.detail, installed: st.installed !== false, running, url: running ? l.url || '' : '', error: running ? '' : l.error || '' };
    },
    async mcpServersStatus(names, opts) {
      const all = this.view().added.filter((a) => a.oauth).map((a) => a.name);
      const list = Array.isArray(names) && names.length ? names.filter((n) => all.includes(n)) : all;
      const out = {};
      await Promise.all(list.map(async (n) => { try { out[n] = await this.mcpSignInStatus(n, opts); } catch (e) { out[n] = { name: n, state: 'unknown', detail: e.message }; } }));
      return { servers: out };
    },
    // Starts the browser sign-in for a hosted MCP server on this computer (claude mcp login). Claude Code opens the browser
    // and keeps the login; the office watches, and gives back the link in case the browser didn't open.
    mcpSignIn(name, by = 'settings') {
      name = String(name || '');
      const def = readJson(files.extras).servers?.[name];
      if (!def || !def.added) throw new Error(`No added MCP server called ${name}`);
      if (!def.url) throw new Error(`${name} runs on this computer and has no browser sign-in: fill in its keys instead.`);
      const l = mcpLogin[name];
      if (l?.running && Date.now() - l.started < 5 * 60e3) return this.mcpSignInStatus(name);
      const state = { running: true, url: '', error: '', started: Date.now(), child: null };
      mcpLogin[name] = state;
      let c;
      try { c = spawn(claudeBin(), ['mcp', 'login', name], { cwd: root, env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5 * 60e3 }); }
      catch (err) { state.running = false; throw new Error(`Couldn't start Claude Code: ${err.message}`); }
      state.child = c;
      let out = '';
      const seen = (d) => { out = (out + d).slice(-4000); const m = out.match(/https:\/\/[^\s"'<>]+/); if (m && !/localhost|127\.0\.0\.1/.test(m[0])) state.url = m[0]; };
      c.stdout.on('data', seen); c.stderr.on('data', seen);
      c.on('error', (err) => { state.running = false; state.error = /ENOENT/.test(err.message) ? 'Claude Code isn\'t installed on this computer.' : err.message; });
      c.on('close', (status) => {
        state.running = false; state.child = null; delete mcpStatus[name];
        if (status && !state.error) state.error = out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').split('\n').map((x) => x.trim()).filter(Boolean).slice(-2).join(' ').slice(0, 200) || 'The sign-in was closed before it finished.';
        if (!status) this.refreshToolCatalog(name).catch(() => {}); // signed in: see whether its tools can be listed live now
      });
      try { fs.mkdirSync(path.dirname(files.audit), { recursive: true }); fs.appendFileSync(files.audit, JSON.stringify({ at: now().toISOString(), by, action: 'mcp', detail: `${name}: browser sign-in started on this computer` }) + '\n'); } catch {}
      return this.mcpSignInStatus(name, { force: true }).then((s) => ({ ...s, started: true }));
    },

    // Checks the key and model(s) without saving anything. Claude runs through Claude Code: its API key is checked
    // with Anthropic; a subscription token can only be checked by Claude Code on the next job.
    async testAi(form) {
      const e = this.aiEnv(form);
      try {
        if (e.VIT_AI_PROVIDER !== 'claude') return { ok: true, detail: await testConnection(e) };
        if (e.claudeMode === 'login') {
          const r2 = spawnSync(process.env.CLAUDE_BIN || 'claude', ['-p', 'Reply with the word OK.', '--max-turns', '1'], { env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '' }, encoding: 'utf8', timeout: 90000 });
          loginSeen.at = 0;
          if (r2.status === 0) return { ok: true, detail: 'The Claude account signed in on this computer answered. The agents will use it.' };
          if (/time limit|auth login|expired|not logged in|log in/i.test(`${r2.stdout}${r2.stderr}`)) return { ok: false, detail: 'This computer isn\'t signed in to Claude, or the login expired. Open Terminal, run claude auth login, sign in, then test again.' };
          return { ok: false, detail: /credit balance|usage limit/i.test(`${r2.stdout}${r2.stderr}`) ? 'That Claude account is over its usage limit right now.' : 'Claude Code didn\'t answer. Check it is installed and signed in here (claude auth login).' };
        }
        const token = e.CLAUDE_CODE_OAUTH_TOKEN, apiKey = e.ANTHROPIC_API_KEY;
        if (e.claudeMode === 'api' || (!token && apiKey)) {
          if (!apiKey) return { ok: false, detail: 'Paste an Anthropic API key (from console.anthropic.com) first.' };
          if (/^sk-ant-oat/.test(apiKey)) return { ok: false, detail: 'That is a Claude subscription token, not an API key: pick "Claude subscription token" instead.' };
          const r = await fetch('https://api.anthropic.com/v1/models?limit=1', { headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(20000) });
          return r.ok ? { ok: true, detail: 'Anthropic accepted the API key.' } : { ok: false, detail: `Anthropic answered ${r.status}: check the API key.` };
        }
        if (!token) return { ok: false, detail: 'Paste a Claude subscription token first: run claude setup-token in a terminal and copy what it prints.' };
        if (/^sk-ant-api/.test(token)) return { ok: false, detail: 'That is an Anthropic API key, not a subscription token: pick "Anthropic API key" instead.' };
        const r = await new Promise((resolve) => { // async, so the office keeps serving while Claude Code answers
          let out = '';
          const c = spawn(process.env.CLAUDE_BIN || 'claude', ['-p', 'Reply with the word OK.', '--max-turns', '1'], { env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token, ANTHROPIC_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 90000 });
          c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
          c.on('error', (error) => resolve({ error }));
          c.on('close', (status) => resolve({ status, stdout: out }));
        });
        if (r.error) return { ok: !!/^sk-ant-oat/.test(token), detail: /^sk-ant-oat/.test(token) ? 'The token looks right. Claude Code isn\'t installed here to try it, so the agents will check it on their first job.' : 'That doesn\'t look like a Claude token (they start sk-ant-oat).' };
        return r.status === 0 ? { ok: true, detail: 'Claude Code signed in with the token and answered.' } : { ok: false, detail: `Claude Code couldn't sign in: ${(r.stderr || r.stdout || '').split('\n').filter((l) => !/^Ignoring .*permissions/.test(l)).join(' ').trim().slice(0, 200) || 'check the token'}` };
      } catch (err) { return { ok: false, detail: err.message }; }
    },

    // Saved to .env. The ticket listener reads .env again before each check, so the next job uses the new engine: no restart.
    setAi(form, by) {
      const before = env().VIT_AI_PROVIDER || 'claude';
      const e = this.aiEnv(form);
      const { provider } = form, apiKey = String(form.apiKey || '').trim();
      if (provider === 'claude') {
        if (form.claudeMode === 'login') {
          writeEnv({ VIT_AI_PROVIDER: 'claude', CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '' });
          loginSeen.at = 0;
          return { ...done(by, 'ai', 'AI engine: claude (the Claude account signed in on this computer)', { installAgents: false, restart: true }), problem: claudeLogin() ? '' : 'This computer isn\'t signed in to Claude: run claude auth login in a terminal.' };
        }
        writeEnv({ VIT_AI_PROVIDER: 'claude', ...(apiKey ? { CLAUDE_CODE_OAUTH_TOKEN: e.CLAUDE_CODE_OAUTH_TOKEN, ANTHROPIC_API_KEY: e.ANTHROPIC_API_KEY } : {}) });
        const signedIn = !!(e.CLAUDE_CODE_OAUTH_TOKEN || e.ANTHROPIC_API_KEY || e.CLAUDE_CODE_USE_BEDROCK === '1');
        return { ...done(by, 'ai', `AI engine: claude${apiKey ? (form.claudeMode === 'api' ? ' (Anthropic API key replaced)' : ' (Claude token replaced)') : ''}`, { installAgents: false, restart: false }), problem: signedIn ? '' : 'Claude isn\'t signed in yet: paste a Claude token or an Anthropic API key.' };
      }
      // one key is kept (VIT_AI_API_KEY): moving from one keyed provider to another needs the new provider's key
      if (!apiKey && !['openai-compatible', before].includes(provider) && before !== 'claude' && env().VIT_AI_API_KEY) throw new Error(`Paste your ${PROVIDERS[provider].name} API key: the saved one is for ${PROVIDERS[before]?.name || before}.`);
      writeEnv({ VIT_AI_PROVIDER: provider, VIT_AI_MODEL: e.VIT_AI_MODEL, VIT_AI_MODEL_FAST: e.VIT_AI_MODEL_FAST, VIT_AI_BASE_URL: e.VIT_AI_BASE_URL, ...(apiKey ? { VIT_AI_API_KEY: apiKey } : {}) });
      let problem = '';
      try { providerConfig(env()); } catch (err) { problem = err.message; }
      return { ...done(by, 'ai', `AI engine: ${provider}${e.VIT_AI_MODEL ? ' / ' + e.VIT_AI_MODEL : ''}${apiKey ? ' (API key replaced)' : ''}`, { installAgents: false, restart: false }), problem };
    },


    // ── Sign-in (office login): providers, Local accounts, groups → roles. Setup in data/sso.json, secrets in .env.
    ssoView() {
      if (!auth) return null;
      const c = auth.config(); const e = env();
      const providers = Object.entries(SSO).map(([id, d]) => {
        const p = c.providers?.[id] || {};
        const fields = ['clientId', ...d.fields, ...(d.kind === 'oidc' ? ['groupsClaim'] : []), 'label'].map((f) => ({ key: f, label: FIELD_LABELS[f], value: f === 'groupsClaim' ? (p[f] ?? d.groupsClaim) : (p[f] || '') }));
        const secretSet = !!e[secretKey(id)];
        return { id, name: d.name, help: d.help, enabled: !!p.enabled, configured: !!(p.clientId && secretSet), secretKey: secretKey(id), secretSet, fields, callback: `/auth/callback/${id}` };
      });
      const override = String(e.VIT_OFFICE_LOGIN || '').toLowerCase();
      return { on: !!c.on, override: ['on', 'off'].includes(override) ? override : '', active: auth.loginOn(), publicUrl: c.publicUrl || '', sessionHours: c.sessionHours,
        providers, local: { enabled: c.local?.enabled !== false, accounts: (c.local?.accounts || []).map((a) => ({ user: a.user, role: a.role })) },
        roleMap: c.roleMap || [], defaultRole: c.defaultRole || 'user', roles: SSO_ROLES };
    },
    setSsoProvider(id, input = {}, by) {
      const c = auth.config();
      const p = cleanProvider(id, input);
      const secret = String(input.secret ?? '');
      if (secret.length > 4000 || /[\n\r]/.test(secret)) throw new Error('Paste the client secret on one line');
      if (secret) writeEnv({ [secretKey(id)]: secret });
      if (p.enabled && !env()[secretKey(id)]) throw new Error('Add the client secret before switching it on');
      c.providers = { ...(c.providers || {}), [id]: p };
      saveSso(c);
      return done(by, 'sign-in', `${SSO[id].name} sign-in ${p.enabled ? 'on' : 'off'}${secret ? ', client secret replaced' : ''}`, { installAgents: false });
    },
    setSsoRoles({ roleMap, defaultRole } = {}, by) {
      const c = { ...auth.config(), ...cleanRoleMap(roleMap, defaultRole) };
      saveSso(c);
      return done(by, 'sign-in', `group roles: ${c.roleMap.map((r) => `${r.group} = ${r.role}`).join(', ') || 'none'}; everyone else: ${c.defaultRole}`, { installAgents: false });
    },
    setSsoLogin({ on, publicUrl, sessionHours, localEnabled } = {}, by) {
      const c = auth.config();
      if (publicUrl !== undefined) {
        const u = String(publicUrl || '').trim().replace(/\/+$/, '');
        if (u && !/^https?:\/\/[^\s/]+$/.test(u)) throw new Error('The office address is like https://itteam.yourcompany.com (no path)');
        c.publicUrl = u;
      }
      if (sessionHours !== undefined) { const h = Number(sessionHours); if (!(h >= 1 && h <= 720)) throw new Error('Stay signed in between 1 and 720 hours'); c.sessionHours = h; }
      if (localEnabled !== undefined) c.local = { ...(c.local || {}), enabled: !!localEnabled };
      if (on !== undefined) c.on = !!on;
      saveSso(c);
      return done(by, 'sign-in', `office sign-in ${c.on ? 'on' : 'off'}${c.publicUrl ? ` at ${c.publicUrl}` : ''}, Local ${c.local?.enabled === false ? 'off' : 'on'}`, { installAgents: false });
    },
    addLocalAccount({ user, password, role } = {}, by) {
      const c = auth.config();
      const u = String(user || '').trim().toLowerCase();
      if (!/^[a-z0-9][\w.@-]{0,59}$/.test(u)) throw new Error('A user name is letters, numbers, dots, dashes or an email address');
      if (!SSO_ROLES.includes(role)) throw new Error('Pick a role');
      if (String(password || '').length < 12) throw new Error('Use a password of 12 characters or more');
      const had = (c.local?.accounts || []).find((a) => a.user === u);
      const accounts = (c.local?.accounts || []).filter((a) => a.user !== u);
      // a password change keeps the rest of the account (its 2FA)
      c.local = { enabled: c.local?.enabled !== false, accounts: [...accounts, { ...(had || {}), user: u, role, hash: hashPassword(String(password)) }] };
      saveSso(c);
      return done(by, 'sign-in', had ? `Local account ${u}: password changed` : `Local account ${u} (${role}) saved`, { installAgents: false });
    },
    removeLocalAccount(user, by) {
      const c = auth.config();
      c.local = { ...(c.local || {}), accounts: (c.local?.accounts || []).filter((a) => a.user !== String(user || '').toLowerCase()) };
      saveSso(c);
      return done(by, 'sign-in', `Local account ${user} removed`, { installAgents: false });
    },

    // ── Chat: Slack and Teams (the Ask IT channel) and webhooks for any other tool. All in .env; secrets write-only.
    chatView() {
      const e = env();
      return {
        slack: { bot: !!e.SLACK_BOT_TOKEN, app: !!e.SLACK_APP_TOKEN, channels: e.ASK_IT_SLACK_CHANNELS || '', connected: !!(e.SLACK_BOT_TOKEN && e.SLACK_APP_TOKEN) },
        teams: { webhook: !!e.TEAMS_REPLY_WEBHOOK, readReplies: (e.TEAMS_READ_REPLIES || 'on') !== 'off', connected: !!e.TEAMS_REPLY_WEBHOOK },
        webhooks: { secret: !!e.WEBHOOK_SECRET, outgoing: (e.OUTGOING_WEBHOOKS || '').split(',').map((x) => x.trim()).filter(Boolean).length, connected: !!e.WEBHOOK_SECRET },
        staff: e.ASK_IT_STAFF || '',
      };
    },
    setChat(input = {}, by) {
      const up = {}, said = [];
      const secret = (k, v, re, msg) => { v = String(v ?? ''); if (!v) return; if (v.length > 4000 || /[\n\r]/.test(v) || (re && !re.test(v))) throw new Error(msg); up[k] = v; said.push(`${k} replaced`); };
      const list = (k, v, re, msg) => { if (v === undefined) return; const items = String(v).split(/[\s,]+/).filter(Boolean); for (const x of items) if (!re.test(x)) throw new Error(`${msg}: ${x}`); up[k] = items.join(','); said.push(`${k} = ${up[k] || '(none)'}`); };
      secret('SLACK_BOT_TOKEN', input.slackBot, /^xoxb-/, 'The Slack bot token starts with xoxb-');
      secret('SLACK_APP_TOKEN', input.slackApp, /^xapp-/, 'The Slack app-level token starts with xapp-');
      secret('TEAMS_REPLY_WEBHOOK', input.teamsWebhook, /^https:\/\//, 'The Teams Workflow address starts with https://');
      list('ASK_IT_SLACK_CHANNELS', input.channels, /^[CG][A-Z0-9]{6,}$/, 'A Slack channel id starts with C (or G) followed by letters and numbers');
      list('ASK_IT_STAFF', input.staff, /^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/, 'Not an email address');
      if (input.outgoing !== undefined) { list('OUTGOING_WEBHOOKS', input.outgoing, /^https:\/\/\S+$/, 'Each outgoing webhook is an https:// address'); said[said.length - 1] = `OUTGOING_WEBHOOKS: ${up.OUTGOING_WEBHOOKS ? up.OUTGOING_WEBHOOKS.split(',').length : 0} address(es)`; }
      if (input.readReplies !== undefined) { up.TEAMS_READ_REPLIES = input.readReplies ? 'on' : 'off'; said.push(`TEAMS_READ_REPLIES = ${up.TEAMS_READ_REPLIES}`); }
      let newSecret = null;
      if (input.newWebhookSecret) { newSecret = crypto.randomBytes(24).toString('hex'); up.WEBHOOK_SECRET = newSecret; said.push('new webhook secret made'); }
      if (!said.length) throw new Error('Nothing to save');
      writeEnv(up);
      // the secret is shown once so it can be pasted into the other tool; it is never logged
      return { ...done(by, 'chat', `chat: ${said.join(', ')}`, { installAgents: false, restart: true }), ...(newSecret ? { secret: newSecret } : {}) };
    },

    // write-only: the value is saved, never returned or logged
    // remote support on one computer, by hand: a command with a one-time code in it (the code is never logged)
    deviceCode({ user }, by) {
      const c = createDeviceStore({ dataDir: p('data'), env: {} }).installCode({ user });
      return { ...done(by, 'device', `made a one-time remote support install command for ${c.user}`, { installAgents: false }), code: c.code, minutes: c.minutes };
    },
    setKey(key, value, by) {
      key = String(key || '').toUpperCase();
      if (!ENV_KEY.test(key) || NEVER.has(key) || (!keyNames().includes(key) && !SECRET.test(key))) throw new Error(`${key} isn't a key that can be set here`);
      const v = String(value ?? '');
      if (v.length > 8000 || /[\n\r]/.test(v)) throw new Error('Paste the key on one line');
      writeEnv({ [key]: v });
      return done(by, 'key', `${v ? 'replaced' : 'cleared'} ${key}`, { installAgents: false, restart: true });
    },

    // a key of your own, for something the list doesn't know yet: name and note in config/custom-keys.json, value in .env
    addKey({ key, value, note } = {}, by) {
      key = String(key || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
      if (!ENV_KEY.test(key) || NEVER.has(key)) throw new Error('Use capital letters, numbers and underscores for the name, like FRESHSERVICE_API_KEY');
      if (keyNames().includes(key) && !customKeys()[key]) throw new Error(`${key} is already on the list. Replace it there instead.`);
      if (key.startsWith('VIT_') || RULE_KEYS.has(key) || AI_KEYS.includes(key)) throw new Error(`${key} is a team setting, not a key`);
      if (SYSTEM_NAME.test(key)) throw new Error(`${key} changes how the system runs, so it can't be added here`);
      const v = String(value ?? '');
      if (!v) throw new Error('Paste the key value too');
      if (v.length > 8000 || /[\n\r]/.test(v)) throw new Error('Paste the key on one line');
      const all = readJson(files.customKeys, { keys: {} });
      all.keys = { ...(all.keys || {}), [key]: { note: String(note || '').replace(/[\n\r]/g, ' ').slice(0, 200), added: now().toISOString(), by } };
      fs.mkdirSync(path.dirname(files.customKeys), { recursive: true });
      fs.writeFileSync(files.customKeys, JSON.stringify(all, null, 2) + '\n');
      writeEnv({ [key]: v });
      return done(by, 'key', `added the key ${key}${all.keys[key].note ? ` (${all.keys[key].note})` : ''}`, { installAgents: false, restart: true });
    },

    // only a key added on this page can be removed: its name goes from config/custom-keys.json and its value from .env
    removeKey(key, by) {
      key = String(key || '').toUpperCase();
      const all = readJson(files.customKeys);
      if (!all.keys?.[key]) throw new Error(`${key} wasn't added here, so it can't be removed. You can replace its value.`);
      delete all.keys[key];
      fs.writeFileSync(files.customKeys, JSON.stringify(all, null, 2) + '\n');
      // emptied, not deleted: a Docker container keeps the values it was created with, and only an empty line clears one at a restart
      writeEnv({ [key]: '' });
      return done(by, 'key', `removed the key ${key}`, { installAgents: false, restart: true });
    },

    // ── First-run setup (/setup): what is filled in, a live test for each connection, and "done" (data/setup.json)
    setupView() {
      const e = env(), extras = readJson(files.extras).servers || {}, has = (...k) => k.every((x) => !!e[x]);
      return {
        done: !!readJson(p('data/setup.json')).done, doneAt: readJson(p('data/setup.json')).at || '', steps: readJson(p('data/setup.json')).steps || [],
        ai: { provider: e.VIT_AI_PROVIDER || 'claude', tokenSet: !!e.CLAUDE_CODE_OAUTH_TOKEN, apiKeySet: !!e.ANTHROPIC_API_KEY, keySet: !!e.VIT_AI_API_KEY },
        company: { idp: e.VIT_IDENTITY_PROVIDER || 'microsoft', domain: e.VIT_COMPANY_DOMAIN || '', senior: e.SENIOR_IT_EMAIL || '', approver: e.CHANGE_APPROVER || '' },
        microsoft: { on: !!extras.microsoft?.enabled, keys: has('MS_TENANT_ID', 'MS_CLIENT_ID', 'MS_CLIENT_SECRET'), tenant: e.MS_TENANT_ID || '', client: e.MS_CLIENT_ID || '' },
        jira: { on: !!extras.jsm?.enabled, keys: has('ATLASSIAN_SITE', 'ATLASSIAN_API_TOKEN'), site: e.ATLASSIAN_SITE || '', email: e.ATLASSIAN_EMAIL || '', copy: e.VIT_JIRA_COPY === 'true' },
        slack: { keys: has('SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN'), channels: e.ASK_IT_SLACK_CHANNELS || '' },
        teams: { keys: !!e.TEAMS_REPLY_WEBHOOK },
        okta: { keys: has('OKTA_ORG_URL', 'OKTA_API_TOKEN'), org: e.OKTA_ORG_URL || '', live: e.OKTA_MODE === 'live' },
        google: { file: e.GOOGLE_SERVICE_ACCOUNT_FILE || '', admin: e.GOOGLE_ADMIN_EMAIL || '', live: e.GOOGLE_MODE === 'live' },
        freshdesk: { on: !!extras.freshdesk?.enabled, keys: has('FRESHDESK_API_KEY', 'FRESHDESK_DOMAIN'), domain: e.FRESHDESK_DOMAIN || '' },
        // the docs apps' quick adds (the same ones as Settings > API keys & MCP servers), and the IT folder
        docs: { app: e.DOCS_APP || 'none', parent: e.DOCS_PARENT || '', folder: e.DOCS_IT_FOLDER || '',
          catalogue: Object.entries(DOCS_QUICK).map(([id, app]) => { const q = QUICK_SERVERS[id]; return { id, app, name: q.servers ? q.servers[0][0] : q.name || id, vendor: q.vendor, about: q.about, oauth: !!(q.oauth || q.servers),
            added: !!extras[q.servers ? q.servers[0][0] : q.name || id], needs: (q.keys || []).map((k) => k.key).filter((k) => !e[k]) }; }) },
        choices: readJson(p('data/setup.json')).choices || {},
      };
    },
    // answers in plain words; never returns a key
    async setupTest(what) {
      const e = env();
      try {
        if (what === 'ai') {
          const r = await this.testAi({ provider: e.VIT_AI_PROVIDER || 'claude', claudeMode: !e.CLAUDE_CODE_OAUTH_TOKEN && e.ANTHROPIC_API_KEY ? 'api' : 'token', model: e.VIT_AI_MODEL, modelFast: e.VIT_AI_MODEL_FAST, baseUrl: e.VIT_AI_BASE_URL });
          if ((e.VIT_AI_PROVIDER || 'claude') === 'claude' && !e.CLAUDE_CODE_OAUTH_TOKEN && !e.ANTHROPIC_API_KEY) {
            const r2 = spawnSync(process.env.CLAUDE_BIN || 'claude', ['-p', 'Reply with the word OK.', '--max-turns', '1'], { env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '' }, encoding: 'utf8', timeout: 90000 });
            if (/time limit|auth login|expired/i.test(`${r2.stdout}${r2.stderr}`)) return { ok: false, detail: 'This computer\'s Claude login has expired. Open Terminal, run claude auth login, sign in, then press Test again. Or paste a token instead.' };
            return r2.status === 0 ? { ok: true, detail: 'No token saved: the agents use the Claude login on this computer, and it answered.' } : { ok: false, detail: 'No Claude token or API key is saved, and this computer isn\'t signed in to Claude either. Paste a token or key above.' };
          }
          return r.ok ? r : { ...r, detail: /credit balance|usage limit/i.test(r.detail) ? 'That Claude account is out of credit or over its usage limit. Use another token, or clear it to use this computer\'s Claude login.' : r.detail };
        }
        if (what === 'microsoft') {
          const s = await createEntra({ env: e }).status();
          if (!s.connected) return { ok: false, detail: `Add ${s.missing_keys.join(', ')} first.` };
          return s.missing_permissions.length ? { ok: false, detail: `Signed in, but the Entra app is missing ${s.missing_permissions.join(', ')} (application permissions, with admin consent).` } : { ok: true, detail: `Signed in to Microsoft with every permission needed${s.can_delete_groups ? ', and group deletes (after approval)' : ''}.` };
        }
        if (what === 'jira') {
          const j = createJsm({ env: e });
          try {
            const s = await j.status();
            if (!s.connected) return { ok: false, detail: `Add ${s.missing_keys.join(' and ')} first.` };
            return s.not_available.length ? { ok: false, detail: `Connected to ${s.site}, but the token can't use ${s.not_available.join(', ')}. ${s.note || 'Add the missing scopes to the token.'}` } : { ok: true, detail: `Connected to ${s.site} with every Jira tool the team uses.` };
          } finally { await j.close().catch(() => {}); }
        }
        if (what === 'slack') {
          if (!e.SLACK_BOT_TOKEN || !e.SLACK_APP_TOKEN) return { ok: false, detail: 'Paste both Slack tokens first.' };
          const call = (m, t) => fetch(`https://slack.com/api/${m}`, { method: 'POST', headers: { authorization: `Bearer ${t}` }, signal: AbortSignal.timeout(15000) }).then((r) => r.json());
          const [bot, app] = await Promise.all([call('auth.test', e.SLACK_BOT_TOKEN), call('apps.connections.open', e.SLACK_APP_TOKEN)]);
          if (!bot.ok) return { ok: false, detail: `Slack refused the bot token (${bot.error}). Copy it again from Install App.` };
          if (!app.ok) return { ok: false, detail: `Slack refused the app-level token (${app.error}). It needs the connections:write scope, and Socket Mode switched on.` };
          return { ok: true, detail: `Connected to the ${bot.team} workspace as ${bot.user}.` };
        }
        if (what === 'teams') {
          if (!e.TEAMS_REPLY_WEBHOOK) return { ok: false, detail: 'Paste the reply Workflow address first.' };
          return /^https:\/\/[^\s]+\.(logic\.azure\.com|powerplatform\.com|powerautomate\.com|microsoft\.com)\//i.test(e.TEAMS_REPLY_WEBHOOK) ? { ok: true, detail: 'The Workflow address is saved. The first answer in Teams confirms it works.' } : { ok: false, detail: 'That doesn\'t look like a Teams Workflow address. Copy it from the trigger "When a Teams webhook request is received".' };
        }
        if (what === 'okta') {
          if (!e.OKTA_ORG_URL || !e.OKTA_API_TOKEN) return { ok: false, detail: 'Add the Okta address and API token first.' };
          const r = await fetch(`${e.OKTA_ORG_URL.replace(/\/+$/, '')}/api/v1/users?limit=1`, { headers: { authorization: `SSWS ${e.OKTA_API_TOKEN}`, accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
          return r.ok ? { ok: true, detail: 'Okta accepted the token and can read users.' } : { ok: false, detail: r.status === 401 ? 'Okta refused the API token. Make a new one under Security > API > Tokens.' : `Okta answered ${r.status}: check the address (https://yourcompany.okta.com) and the token's admin role.` };
        }
        if (what === 'google') {
          if (!e.GOOGLE_SERVICE_ACCOUNT_FILE || !e.GOOGLE_ADMIN_EMAIL) return { ok: false, detail: 'Add the key file location and the admin email first.' };
          let k; try { k = JSON.parse(fs.readFileSync(path.resolve(root, e.GOOGLE_SERVICE_ACCOUNT_FILE), 'utf8')); } catch { return { ok: false, detail: `Can't read the key file at ${e.GOOGLE_SERVICE_ACCOUNT_FILE}. Put the downloaded JSON key in the config folder and give its path.` }; }
          if (k.type !== 'service_account' || !k.client_email || !k.private_key) return { ok: false, detail: 'That file isn\'t a service account key. Download a JSON key from the service account\'s Keys tab.' };
          return { ok: true, detail: `Key file found for ${k.client_email}. Google checks domain-wide delegation on the first lookup.` };
        }
        if (what === 'freshdesk') {
          if (!e.FRESHDESK_API_KEY || !e.FRESHDESK_DOMAIN) return { ok: false, detail: 'Add the Freshdesk domain and API key first.' };
          const host = e.FRESHDESK_DOMAIN.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
          const r = await fetch(`https://${host}/api/v2/tickets?per_page=1`, { headers: { authorization: `Basic ${Buffer.from(`${e.FRESHDESK_API_KEY}:X`).toString('base64')}` }, signal: AbortSignal.timeout(15000) });
          return r.ok ? { ok: true, detail: `Connected to ${host}.` } : { ok: false, detail: r.status === 401 ? 'Freshdesk refused the API key. Copy it again from Profile settings.' : `Freshdesk answered ${r.status}: check the domain (yourcompany.freshdesk.com).` };
        }
        throw new Error('Unknown connection');
      } catch (err) { return { ok: false, detail: String(err.message || err).slice(0, 300) }; }
    },
    // the wizard's plain (non-secret) values and its picks; secrets go through setKey / setChat
    // the steps ticked so far, kept on the office so coming back to /setup shows them
    setupSteps(steps, by) {
      const STEPS = ['ai', 'company', 'idp', 'desk', 'chat', 'docs', 'finish'];
      const list = [...new Set((Array.isArray(steps) ? steps : []).map(String).filter((x) => STEPS.includes(x)))];
      fs.mkdirSync(p('data'), { recursive: true });
      fs.writeFileSync(p('data/setup.json'), JSON.stringify({ ...readJson(p('data/setup.json')), steps: list }, null, 2) + '\n');
      return { ok: true, steps: list };
    },
    setupSave({ values = {}, choices } = {}, by) {
      const ALLOWED = { OKTA_ORG_URL: /^https:\/\/[a-z0-9.-]+$/i, OKTA_MODE: /^(live|simulated)$/, GOOGLE_MODE: /^(live|simulated)$/, GOOGLE_SERVICE_ACCOUNT_FILE: /^[\w./ -]{1,200}$/, GOOGLE_ADMIN_EMAIL: /^[^@\s]+@[^@\s]+\.[^@\s]+$/,
        FRESHDESK_DOMAIN: /^[a-z0-9.-]+\.freshdesk\.com$/i, MS_TENANT_ID: /^[\w.-]{1,100}$/, MS_CLIENT_ID: /^[\w-]{1,100}$/, ATLASSIAN_SITE: /^[a-z0-9][a-z0-9-]*\.atlassian\.net$/i, ATLASSIAN_EMAIL: /^([^@\s]+@[^@\s]+\.[^@\s]+)?$/,
        DOCS_PUBLISH_URL: /^https:\/\/\S{3,300}$/ };
      const up = {};
      for (const [k, v] of Object.entries(values)) {
        if (!ALLOWED[k]) throw new Error(`${k} can't be set here`);
        const val = String(v ?? '').trim().replace(/\/+$/, '');
        if (val && !ALLOWED[k].test(val)) throw new Error({ OKTA_ORG_URL: 'The Okta address looks like https://yourcompany.okta.com', FRESHDESK_DOMAIN: 'The Freshdesk domain looks like yourcompany.freshdesk.com', DOCS_PUBLISH_URL: 'The docs URL starts with https://', ATLASSIAN_SITE: 'The Jira site looks like yourcompany.atlassian.net' }[k] || `Check ${k}`);
        if (val) up[k] = val;
      }
      if (Object.keys(up).length) writeEnv(up);
      if (choices) {
        const s0 = readJson(p('data/setup.json'));
        fs.mkdirSync(p('data'), { recursive: true });
        fs.writeFileSync(p('data/setup.json'), JSON.stringify({ ...s0, choices: { ...(s0.choices || {}), ...Object.fromEntries(Object.entries(choices).filter(([k, v]) => ['idp', 'desk', 'chat', 'docs'].includes(k) && /^[a-z-]{1,20}$/.test(v))) } }, null, 2) + '\n');
      }
      return done(by, 'setup', `setup: ${Object.keys(up).join(', ') || 'choices saved'}`, { installAgents: false, restart: !!Object.keys(up).length });
    },
    setupDone(by) {
      fs.mkdirSync(p('data'), { recursive: true });
      fs.writeFileSync(p('data/setup.json'), JSON.stringify({ ...readJson(p('data/setup.json')), done: true, at: now().toISOString(), by }, null, 2) + '\n');
      return done(by, 'setup', 'finished the first-run setup', { installAgents: false });
    },
  };
}

// who is signed in: the user name from the office login (Caddy basic auth); the password is ignored
export function whoFrom(req) {
  if (req.vitUser) return String(req.vitUser.email || req.vitUser.name).replace(/[^\w.@-]/g, '').slice(0, 60);
  const h = String(req.headers.authorization || '');
  if (h.startsWith('Basic ')) { const u = Buffer.from(h.slice(6), 'base64').toString('utf8').split(':')[0]; if (u) return u.replace(/[^\w.@-]/g, '').slice(0, 60); }
  return 'local';
}

// Settings change the team, so they open only where a login protects the office (VIT_SETTINGS=on, set
// with Caddy in front) or for someone on this machine itself.
export function settingsAllowed(req, env = process.env) {
  if (String(env.VIT_SETTINGS || '').toLowerCase() === 'off') return false;
  if (req.vitUser) return req.vitUser.role === 'senior-it'; // signed in through the office's own sign-in
  if (String(env.VIT_SETTINGS || '').toLowerCase() === 'on') {
    // VIT_SETTINGS_USERS: the office logins that count as senior IT (comma-separated); empty = any login
    const who = String(env.VIT_SETTINGS_USERS || '').split(',').map((x) => x.trim()).filter(Boolean);
    return !who.length || who.includes(whoFrom(req));
  }
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress) && !req.headers['x-forwarded-for'] && !req.headers.forwarded;
}
