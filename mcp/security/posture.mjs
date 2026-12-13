// The Head of Security's view of the corporate estate: security findings pulled together from the endpoint
// review (encryption, missing patches, unsupported OS), the network review (open/weak Wi-Fi, firewall firmware)
// and alert trends, plus the baseline controls in config/security-baseline.json that a person must confirm.
// Read-only. Work goes on a project checklist (openSecurityProject).
import path from 'node:path';
import { readJson } from '../integrations/lib.mjs';

export async function postureReview({ configDir, endpoints, network, alerts }) {
  const findings = [];
  const add = (key, area, title, detail, action, owner) => findings.push({ key, area, title, detail, action, owner });
  try {
    const e = await endpoints.review();
    for (const f of e.findings.filter((f) => ['Security', 'Expiring'].includes(f.area) || /^unsupported:/.test(f.key)))
      add(`ep:${f.key}`, 'Endpoints', f.title, f.detail, f.action, 'infrastructure-engineer');
  } catch (err) { add('ep:unavailable', 'Visibility', 'Endpoint data unavailable', String(err.message), 'Check the Intune/Jamf connection.', 'head-of-security'); }
  try {
    const n = await network.review();
    for (const f of n.findings.filter((f) => f.area === 'Wi-Fi security' || (f.area === 'Firmware' && /firewall|panos/i.test(f.key + f.title))))
      add(`net:${f.key}`, 'Network', f.title, f.detail, f.action, 'infrastructure-engineer');
  } catch (err) { add('net:unavailable', 'Visibility', 'Network data unavailable', String(err.message), 'Check the network connections.', 'head-of-security'); }
  const st = alerts.stats();
  for (const n of st.noisy.filter((x) => x.fired >= 10)) add(`noisy:${n.title}`, 'Detection', `Noisy alert: "${n.title}" fired ${n.fired} times this week`, 'Noise hides real attacks.', 'Tune the rule (thresholds, exclusions for known-good) in the source platform.', 'head-of-security');
  const base = readJson(path.join(configDir, 'security-baseline.json'), { controls: [] }).controls || [];
  const controls = base.map((c) => ({ key: `control:${c.id}`, area: 'Baseline control', title: c.title, detail: c.why, action: `Confirm: ${c.check}`, owner: c.owner || 'head-of-security' }));
  const counts = findings.reduce((m, f) => ({ ...m, [f.area]: (m[f.area] || 0) + 1 }), {});
  return { findings, counts, alerts: st, baseline_controls: controls };
}

// One project ticket with a checklist (subtask per item) for a security piece of work; re-runs add only new items.
export async function openSecurityProject(sd, { configDir, name, template, title, notes = '', items = [], owner = 'head-of-security', requester = 'head-of-security', related_ticket }) {
  const templates = readJson(path.join(configDir, 'security-project-templates.json'), { templates: {} }).templates;
  const tpl = template ? templates[template] : null;
  if (template && !tpl) throw new Error(`Unknown template "${template}". Use one of: ${Object.keys(templates).join(', ')}`);
  const kind = `security:${template || 'custom'}:${String(name).toLowerCase()}`;
  const open = (await sd.search({ limit: 300 })).find((t) => t.type === 'project' && t.meta?.kind === kind && !['resolved', 'closed'].includes(t.status));
  const parent = open || await sd.createTicket({ type: 'project', summary: title || `${tpl ? tpl.name : 'Security work'}: ${name}`, description: `${tpl ? tpl.description : 'Security checklist.'}${related_ticket ? `\nRelated ticket: ${related_ticket}` : ''}${notes ? `\n\n${notes}` : ''}\n\nEach subtask says what "checked and passed" means. Close it only when that's true.`, requester, priority: template === 'incident' ? 'P1' : template === 'vulnerability' ? 'P2' : 'P3', category: 'security', assignee: owner, meta: { kind, keys: [] } });
  const have = new Set((await sd.getTicket(parent.id)).meta?.keys || []);
  let step = (await sd.listSubtasks(parent.id)).length;
  const added = [];
  const all = [
    ...(tpl ? tpl.steps.map((s, i) => ({ key: `step:${i + 1}`, summary: `${i + 1}. ${s.title}`, description: `${s.do}\n\nChecked and passed when: ${s.pass}`, owner: s.owner })) : []),
    ...items.map((f) => ({ key: f.key, summary: `[${f.area || 'Security'}] ${f.title}`, description: `${f.detail || ''}\n\nTo do: ${f.action}\n\nChecked and passed when: ${f.pass || 'the next review no longer reports it.'}`, owner: f.owner })),
  ];
  for (const it of all) {
    if (have.has(it.key)) continue;
    const t = await sd.createTicket({ type: 'subtask', parent: parent.id, step: ++step, summary: it.summary.slice(0, 200), description: it.description, requester, priority: 'P3', category: 'security', assignee: it.owner || 'it-admin', meta: { key: it.key } });
    added.push(t.id); have.add(it.key);
  }
  await sd.updateTicket(parent.id, { meta: { keys: [...have] } });
  return { project: parent.id, created: !open, added: added.length, subtasks: added, total_items: have.size };
}
