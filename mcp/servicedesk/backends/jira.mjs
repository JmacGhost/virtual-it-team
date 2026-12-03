// Jira Cloud backend (Jira Software or Jira Service Management) using the REST API v3.
// Our own fields (status, step, meta, approval flag, agent) are kept in an issue property "vit",
// and the Jira status is moved with a best-effort transition so people see progress in Jira too.
//
// Env: JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN, JIRA_PROJECT_KEY
// Optional: JIRA_TASK_TYPE (default "Task"), JIRA_SUBTASK_TYPE (default "Subtask"),
//           JIRA_STATUS_MAP (JSON, our status -> Jira status name)
import { createLocalBackend } from './local.mjs';

const DEFAULT_STATUS_MAP = {
  new: 'To Do', triaged: 'To Do', in_progress: 'In Progress', waiting_on_user: 'In Progress',
  escalated: 'In Progress', resolved: 'Done', closed: 'Done',
};
const STATUSES = Object.keys(DEFAULT_STATUS_MAP);

export function createJiraBackend(env, { kbDir, dataDir, fetchImpl = fetch } = {}) {
  for (const k of ['JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'JIRA_PROJECT_KEY'])
    if (!env[k]) throw new Error(`Jira backend needs ${k}`);
  const base = env.JIRA_BASE_URL.replace(/\/$/, '');
  const auth = 'Basic ' + Buffer.from(`${env.JIRA_EMAIL}:${env.JIRA_API_TOKEN}`).toString('base64');
  const taskType = env.JIRA_TASK_TYPE || 'Task';
  const subtaskType = env.JIRA_SUBTASK_TYPE || 'Subtask';
  const statusMap = { ...DEFAULT_STATUS_MAP, ...(env.JIRA_STATUS_MAP ? JSON.parse(env.JIRA_STATUS_MAP) : {}) };
  const kb = createLocalBackend({ dataDir, kbDir }); // KB stays local for now (Confluence later)

  async function api(method, path, body) {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: { authorization: auth, accept: 'application/json', 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return null;
    const text = await res.text();
    if (!res.ok) throw new Error(`Jira ${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }
  const adf = (text) => ({ type: 'doc', version: 1, content: String(text || ' ').split('\n').map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })) });
  const adfText = (doc) => (doc?.content || []).map((p) => (p.content || []).map((c) => c.text || '').join('')).join('\n');
  const getProp = async (key) => {
    try { return (await api('GET', `/rest/api/3/issue/${key}/properties/vit`)).value; } catch { return {}; }
  };
  const setProp = (key, value) => api('PUT', `/rest/api/3/issue/${key}/properties/vit`, value);

  function toTicket(issue, vit = {}, comments) {
    const f = issue.fields || {};
    return {
      id: issue.key,
      status: vit.status || 'new',
      priority: vit.priority || 'P3',
      category: vit.category || 'uncategorised',
      summary: f.summary,
      description: adfText(f.description),
      requester: vit.requester || '',
      device: vit.device ?? null,
      channel: vit.channel || 'claude',
      assignee: vit.assignee || 'help-desk-lead',
      approval_needed: !!vit.approval_needed,
      type: vit.type || 'ticket',
      parent: f.parent?.key || vit.parent || null,
      step: vit.step ?? null,
      meta: vit.meta || {},
      jira_status: f.status?.name,
      url: `${base}/browse/${issue.key}`,
      ...(comments ? { comments } : {}),
      created_at: f.created,
      updated_at: f.updated,
    };
  }

  async function moveJiraStatus(key, ourStatus) {
    const target = statusMap[ourStatus];
    if (!target) return;
    const { transitions } = await api('GET', `/rest/api/3/issue/${key}/transitions`);
    const t = transitions.find((x) => x.to?.name?.toLowerCase() === target.toLowerCase());
    if (t) await api('POST', `/rest/api/3/issue/${key}/transitions`, { transition: { id: t.id } });
  }

  return {
    name: 'jira',
    statuses: STATUSES,

    async createTicket(input) {
      const isSub = ['subtask', 'handoff'].includes(input.type) && input.parent;
      const created = await api('POST', '/rest/api/3/issue', {
        fields: {
          project: { key: env.JIRA_PROJECT_KEY },
          issuetype: { name: isSub ? subtaskType : taskType },
          summary: input.summary,
          description: adf(input.description),
          labels: ['virtual-it-team', `vit-${input.type || 'ticket'}`, `vit-${input.category || 'uncategorised'}`],
          ...(isSub ? { parent: { key: input.parent } } : {}),
        },
      });
      const vit = {
        status: 'new', priority: input.priority ?? 'P3', category: input.category ?? 'uncategorised',
        requester: input.requester, device: input.device ?? null, channel: input.channel ?? 'claude',
        assignee: input.assignee ?? 'help-desk-lead', approval_needed: false, type: input.type ?? 'ticket',
        parent: input.parent ?? null, step: input.step ?? null, meta: input.meta ?? {},
      };
      await setProp(created.key, vit);
      return this.getTicket(created.key);
    },

    async getTicket(id) {
      const issue = await api('GET', `/rest/api/3/issue/${id}?fields=summary,description,status,parent,created,updated`);
      const vit = await getProp(id);
      const c = await api('GET', `/rest/api/3/issue/${id}/comment?maxResults=100`);
      const comments = (c.comments || []).map((x) => {
        const body = adfText(x.body);
        const m = body.match(/^\[(internal|public)\]\[([^\]]+)\] ([\s\S]*)$/);
        return { at: x.created, author: m ? m[2] : x.author?.displayName, visibility: m ? m[1] : 'public', body: m ? m[3] : body };
      });
      return toTicket(issue, vit, comments);
    },

    async updateTicket(id, patch) {
      if (patch.status && !STATUSES.includes(patch.status)) throw new Error(`Unknown status ${patch.status}`);
      const vit = await getProp(id);
      for (const k of ['status', 'priority', 'category', 'assignee', 'device', 'approval_needed'])
        if (patch[k] !== undefined) vit[k] = patch[k];
      if (patch.meta) vit.meta = { ...(vit.meta || {}), ...patch.meta };
      await setProp(id, vit);
      if (patch.summary) await api('PUT', `/rest/api/3/issue/${id}`, { fields: { summary: patch.summary } });
      if (patch.status) await moveJiraStatus(id, patch.status).catch(() => {});
      return this.getTicket(id);
    },

    async addComment(id, { body, visibility = 'internal', author = 'agent' }) {
      // Internal notes are tagged; in Jira Service Management you can map these to internal comments.
      await api('POST', `/rest/api/3/issue/${id}/comment`, { body: adf(`[${visibility}][${author}] ${body}`) });
      return { at: new Date().toISOString(), author, visibility, body };
    },

    async search({ query = '', status, requester, limit = 20 }) {
      const clauses = [`project = "${env.JIRA_PROJECT_KEY}"`, 'labels = "virtual-it-team"'];
      if (query) clauses.push(`text ~ "${query.replace(/["\\]/g, ' ')}"`);
      const res = await api('POST', '/rest/api/3/search/jql', {
        jql: clauses.join(' AND ') + ' ORDER BY created DESC',
        maxResults: Math.min(limit, 100),
        fields: ['summary', 'description', 'status', 'parent', 'created', 'updated'],
        properties: ['vit'],
      });
      return (res.issues || [])
        .map((i) => toTicket(i, i.properties?.vit || {}))
        .filter((t) => (!status || t.status === status) && (!requester || t.requester === requester));
    },

    async listSubtasks(parentId) {
      const res = await api('POST', '/rest/api/3/search/jql', {
        jql: `parent = "${parentId}" ORDER BY created ASC`,
        maxResults: 100,
        fields: ['summary', 'description', 'status', 'parent', 'created', 'updated'],
        properties: ['vit'],
      });
      return (res.issues || []).map((i) => toTicket(i, i.properties?.vit || {})).sort((a, b) => (a.step ?? 0) - (b.step ?? 0));
    },

    kbSearch: (q) => kb.kbSearch(q),
    kbSave: (f, m) => kb.kbSave(f, m),
  };
}
