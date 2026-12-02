// Built-in ticket store: JSON file + Markdown KB folder.
// Every backend exports the same functions; see backends/README.md.
import fs from 'node:fs';
import path from 'node:path';

const STATUSES = ['new', 'triaged', 'in_progress', 'waiting_on_user', 'escalated', 'resolved', 'closed'];

export function createLocalBackend({ dataDir, kbDir }) {
  const file = path.join(dataDir, 'tickets.json');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(kbDir, { recursive: true });

  const load = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { next: 1001, tickets: [] });
  const save = (db) => {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, file);
  };
  const now = () => new Date().toISOString();
  const find = (db, id) => {
    const t = db.tickets.find((x) => x.id === id);
    if (!t) throw new Error(`Ticket ${id} not found`);
    return t;
  };

  return {
    name: 'local',
    statuses: STATUSES,

    createTicket(input) {
      const db = load();
      const t = {
        id: `HD-${db.next++}`,
        status: 'new',
        priority: input.priority ?? 'P3',
        category: input.category ?? 'uncategorised',
        summary: input.summary,
        description: input.description ?? '',
        requester: input.requester,
        device: input.device ?? null,
        channel: input.channel ?? 'claude',
        assignee: input.assignee ?? 'help-desk-lead',
        approval_needed: false,
        type: input.type ?? 'ticket',
        parent: input.parent ?? null,
        step: input.step ?? null,
        meta: input.meta ?? {},
        comments: [],
        created_at: now(),
        updated_at: now(),
      };
      db.tickets.push(t);
      save(db);
      return t;
    },

    getTicket(id) {
      return find(load(), id);
    },

    updateTicket(id, patch) {
      const db = load();
      const t = find(db, id);
      if (patch.status && !STATUSES.includes(patch.status)) throw new Error(`Unknown status ${patch.status}`);
      for (const k of ['status', 'priority', 'category', 'summary', 'assignee', 'device', 'approval_needed']) {
        if (patch[k] !== undefined) t[k] = patch[k];
      }
      if (patch.meta) t.meta = { ...(t.meta || {}), ...patch.meta };
      t.updated_at = now();
      save(db);
      return t;
    },

    addComment(id, { body, visibility = 'internal', author = 'agent' }) {
      const db = load();
      const t = find(db, id);
      const c = { at: now(), author, visibility, body };
      t.comments.push(c);
      t.updated_at = now();
      save(db);
      return c;
    },

    search({ query = '', status, requester, limit = 20 }) {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      return load()
        .tickets.filter((t) => (!status || t.status === status) && (!requester || t.requester === requester))
        .filter((t) => {
          const hay = `${t.id} ${t.summary} ${t.description} ${t.category}`.toLowerCase();
          return words.every((w) => hay.includes(w));
        })
        .slice(-limit)
        .reverse()
        .map(({ comments, ...rest }) => ({ ...rest, comment_count: comments.length }));
    },

    listSubtasks(parentId) {
      return load()
        .tickets.filter((t) => t.parent === parentId)
        .sort((a, b) => (a.step ?? 0) - (b.step ?? 0));
    },

    kbSearch(query) {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      return fs
        .readdirSync(kbDir)
        .filter((f) => f.endsWith('.md'))
        .map((f) => {
          const text = fs.readFileSync(path.join(kbDir, f), 'utf8');
          const lower = text.toLowerCase();
          const score = words.reduce((s, w) => s + (lower.includes(w) ? 1 : 0), 0);
          const title = (text.match(/^title:\s*(.+)$/m) || [, f])[1].trim();
          return { file: f, title, score, text };
        })
        .filter((a) => a.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);
    },

    kbSave(fileName, markdown) {
      const safe = fileName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
      if (!safe) throw new Error('Invalid file name');
      const p = path.join(kbDir, `${safe}.md`);
      fs.writeFileSync(p, markdown);
      return { file: `${safe}.md` };
    },
  };
}
