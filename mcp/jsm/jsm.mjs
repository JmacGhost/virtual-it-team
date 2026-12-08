// Jira Service Management through Atlassian's own MCP server (https://mcp.atlassian.com/v2/mcp).
// This sits between the agents and Atlassian, and passes on only the tools listed here:
//  - tools that approve requests or change plans are never passed on (only people approve)
//  - "discover" and the "execute" tools are never passed on (they can run any other tool, whatever the agent's level)
//  - every call goes to the one Atlassian site set in Settings, whatever the agent asks for
// Keys: ATLASSIAN_SITE, ATLASSIAN_EMAIL, ATLASSIAN_API_TOKEN (a token with scopes). Leave the email empty for a
// service account API key.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export const URL_ALL = 'https://mcp.atlassian.com/v2/mcp?tools=all';
export const READ = ['searchJsmRequests', 'getJsmRequest', 'getJsmRequestActionMetadata', 'getJsmRequestCreationOptions', 'getJsmRequestTypeFields', 'getJsmAgentAvailability', 'getJsmOpsAlerts', 'getJsmOpsScheduleInfo', 'getJsmOpsTeamInfo', 'getJiraIssue', 'listJiraIssueComments', 'searchJiraIssuesUsingJql'];
export const WRITE = ['createJsmRequest', 'transitionJsmRequest', 'addOrEditJiraIssueComment'];
const SAFE = [...READ, ...WRITE];

export function createJsm({ env = process.env, fetchImpl = fetch, transport = null, pass = SAFE } = {}) { // pass: only the team's own ticket copy (copy.mjs) uses another list, never the agents
  const PASS = new Set(pass);
  const site = String(env.ATLASSIAN_SITE || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const token = String(env.ATLASSIAN_API_TOKEN || '').trim(), email = String(env.ATLASSIAN_EMAIL || '').trim();
  const missing = [!site && 'ATLASSIAN_SITE', !token && 'ATLASSIAN_API_TOKEN'].filter(Boolean);
  let up = null;
  const hide = (s) => (token ? String(s).split(token).join('***') : String(s));

  async function connect() {
    if (missing.length) throw new Error(`Jira Service Management isn't set up yet. Senior IT needs to add ${missing.join(' and ')} in Settings > Keys.`);
    if (!/^[a-z0-9][a-z0-9-]*\.atlassian\.net$/.test(site)) throw new Error('ATLASSIAN_SITE should look like yourcompany.atlassian.net.');
    const r = await fetchImpl(`https://${site}/_edge/tenant_info`);
    const cloudId = r.ok ? (await r.json().catch(() => ({}))).cloudId : null;
    if (!cloudId) throw new Error(`There's no Atlassian site at ${site}. Check ATLASSIAN_SITE.`);
    const client = new Client({ name: 'virtual-it-team', version: '1.0.0' });
    const authorization = email ? `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` : `Bearer ${token}`;
    try { await client.connect(transport || new StreamableHTTPClientTransport(new URL(URL_ALL), { requestInit: { headers: { Authorization: authorization } } })); }
    catch (e) { throw new Error(/401|403|unauthori|forbidden/i.test(e.message) ? 'Atlassian refused the key. Check the email and token, and that an admin allowed API tokens (Atlassian Administration > Rovo > Rovo MCP server > Authentication).' : `Couldn't reach Atlassian: ${hide(e.message).slice(0, 200)}`); }
    const all = []; let cursor;
    do { const page = await client.listTools(cursor ? { cursor } : undefined); all.push(...page.tools); cursor = page.nextCursor; } while (cursor);
    return { client, cloudId, tools: all.filter((t) => PASS.has(t.name)) };
  }
  const upstream = () => (up ||= connect().catch((e) => { up = null; throw e; }));
  const hasCloudId = (t) => !!t.inputSchema?.properties?.cloudId;

  return {
    async status() {
      if (missing.length) return { connected: false, missing_keys: missing };
      const { tools } = await upstream(), names = tools.map((t) => t.name), lacks = (l) => l.filter((x) => !names.includes(x));
      return { connected: true, live: true, site, signed_in_as: email || 'a service account', can_read: READ.filter((x) => names.includes(x)), can_change: WRITE.filter((x) => names.includes(x)),
        not_available: [...lacks(READ), ...lacks(WRITE)], ...(lacks(READ).length ? { note: 'Atlassian hides tools the token has no scope for. The token needs read:jsm, read:jira and search:jira (agent-interface) to look things up.' } : {}) };
    },
    // the agents never see or choose the site
    async tools() {
      return (await upstream()).tools.map((t) => {
        if (!hasCloudId(t)) return t;
        const { cloudId, ...properties } = t.inputSchema.properties;
        return { ...t, inputSchema: { ...t.inputSchema, properties, required: (t.inputSchema.required || []).filter((x) => x !== 'cloudId') } };
      });
    },
    async call(name, args = {}) {
      if (!PASS.has(name)) throw new Error(`${name} isn't available here. Approvals in Jira Service Management are given by people, in Jira.`);
      const { client, cloudId, tools } = await upstream(), t = tools.find((x) => x.name === name);
      if (!t) throw new Error(`Atlassian doesn't offer ${name} with this key. The token is probably missing a scope. Run jsm_status.`);
      const { cloudId: _, ...rest } = args;
      return client.callTool({ name, arguments: hasCloudId(t) ? { ...rest, cloudId } : rest });
    },
    close: async () => { if (up) await (await up).client.close(); },
  };
}
