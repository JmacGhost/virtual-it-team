// The IT asset register: what devices exist, who has them, how old they are.
// Kept in data/assets.json (export it from Firstbase or your MDM, or let the IT Asset Manager maintain it).
// Guardrails: no deletes; only a few fields can change; replacements in live mode need a human to approve the spend.
import path from 'node:path';
import { readJson, writeJson, now } from './lib.mjs';

const EDITABLE = ['assigned_to', 'status', 'notes', 'serial', 'purchase_date', 'model', 'type'];
const STATUSES = ['in_use', 'spare', 'broken', 'replacement_ordered', 'return_pending', 'returned', 'retired', 'lost'];

export function createAssets({ env = {}, dataDir, hr, firstbase }) {
  const file = path.join(dataDir, 'assets.json');
  const load = () => readJson(file, { assets: [] });
  const save = (db) => writeJson(file, db);
  const REFRESH_YEARS = Number(env.VIT_REFRESH_YEARS || 3);
  const ageYears = (a) => (a.purchase_date ? (Date.now() - Date.parse(a.purchase_date)) / (365.25 * 864e5) : null);
  const withAge = (a) => ({ ...a, age_years: ageYears(a) === null ? null : Math.round(ageYears(a) * 10) / 10, refresh_due: ageYears(a) !== null && ageYears(a) >= REFRESH_YEARS });
  const find = (db, id) => { const a = db.assets.find((x) => x.id === id); if (!a) throw new Error(`No asset ${id}`); return a; };

  return {
    list({ person, status } = {}) {
      const who = person ? hr.getPerson(person).work_email : null;
      return load().assets.filter((a) => (!who || a.assigned_to === who) && (!status || a.status === status)).map(withAge);
    },

    // Housekeeping report: what needs attention in the register.
    review() {
      const all = load().assets.map(withAge);
      let leavers = [];
      try { leavers = hr.listLeavers().map((p) => p.work_email); } catch {}
      const active = all.filter((a) => !['retired', 'returned', 'lost'].includes(a.status));
      return {
        refresh_years: REFRESH_YEARS,
        total: all.length,
        refresh_due: active.filter((a) => a.refresh_due && a.status === 'in_use'),
        broken: active.filter((a) => a.status === 'broken'),
        missing_details: active.filter((a) => !a.serial || !a.purchase_date || !a.model),
        held_by_leavers: active.filter((a) => a.assigned_to && leavers.includes(a.assigned_to)),
        spares: active.filter((a) => a.status === 'spare'),
      };
    },

    update({ asset_id, changes, ticket_id }) {
      const db = load();
      const a = find(db, asset_id);
      for (const k of Object.keys(changes)) if (!EDITABLE.includes(k)) throw new Error(`"${k}" can't be changed here. Editable: ${EDITABLE.join(', ')}`);
      if (changes.status && !STATUSES.includes(changes.status)) throw new Error(`Unknown status. Use one of: ${STATUSES.join(', ')}`);
      if (changes.assigned_to) changes.assigned_to = hr.getPerson(changes.assigned_to).work_email;
      Object.assign(a, changes, { updated_at: now() });
      a.history = [...(a.history || []), { at: now(), changes, ticket_id: ticket_id || null }].slice(-20);
      save(db);
      return withAge(a);
    },

    add({ type, model, serial, assigned_to, purchase_date, source = 'manual' }) {
      const db = load();
      const id = `AST-${String(db.assets.length + 1).padStart(4, '0')}`;
      const a = { id, type, model, serial: serial || '', assigned_to: assigned_to ? hr.getPerson(assigned_to).work_email : null, purchase_date: purchase_date || '', status: assigned_to ? 'in_use' : 'spare', source, created_at: now() };
      db.assets.push(a);
      save(db);
      return withAge(a);
    },

    // Broken screen, lost device, or due a refresh. Simulation places a Firstbase replacement order;
    // with a real Firstbase key it stops for a human to approve the spend and place the order.
    async requestReplacement({ asset_id, reason, ticket_id }) {
      const db = load();
      const a = find(db, asset_id);
      if (!a.assigned_to) throw new Error(`${asset_id} isn't assigned to anyone`);
      const age = ageYears(a);
      if (reason === 'refresh' && (age === null || age < REFRESH_YEARS)) throw new Error(`${asset_id} is ${age === null ? 'of unknown age' : age.toFixed(1) + ' years old'}; refresh starts at ${REFRESH_YEARS} years. Ask a human if it should be replaced anyway.`);
      if (firstbase.mode === 'live') {
        Object.assign(a, { status: reason === 'refresh' ? a.status : 'broken', replacement: { reason, requested_at: now(), ticket_id, needs_approval: true } });
        save(db);
        return { needs_human: true, asset: withAge(a), next: 'Set approval_needed on the ticket: a person approves the cost and places the replacement order in Firstbase.' };
      }
      const st = readJson(path.join(dataDir, 'mock', 'firstbase.json'), { people: [], orders: [] });
      const order = { id: `sim-order-repl-${st.orders.length + 1}`, personId: a.assigned_to, status: 'ORDERED', orderType: 'REPLACEMENT', createdAt: now(), expectedBy: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10), orderItems: [{ id: 'r1', title: `Replacement for ${a.model}`, status: 'ORDERED' }] };
      st.orders.push(order);
      writeJson(path.join(dataDir, 'mock', 'firstbase.json'), st);
      Object.assign(a, { status: 'replacement_ordered', replacement: { reason, requested_at: now(), ticket_id, order_id: order.id } });
      save(db);
      return { simulated: true, order_id: order.id, expected_by: order.expectedBy, asset: withAge(a) };
    },
  };
}
