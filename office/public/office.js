const STATUSES = ['idle', 'briefing', 'working', 'reporting', 'done', 'meeting', 'problem'];
const color = (s) => `var(--${STATUSES.includes(s) ? s : 'idle'})`;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const hhmm = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
let S = null, selected = null;

$('.legend').innerHTML = [['idle', 'Idle'], ['working', 'Working'], ['done', 'Done'], ['problem', 'Problem']].map(([s, l]) => `<span><i class="dot" style="background:${color(s)}"></i>${l}</span>`).join('');

function render() {
  if (!S) return;
  $('#company').textContent = S.company;
  const byDept = (d) => S.agents.filter((a) => a.department === d.id);
  $('#floor').innerHTML = S.departments.map((d) => `
    <div class="room"><h3>${esc(d.name)}</h3><div class="desks">
    ${byDept(d).map((a) => {
      const last = a.activity.at(-1);
      return `<div class="desk ${a.status} ${a.planned ? 'planned' : ''} ${selected === a.id ? 'sel' : ''}" data-id="${esc(a.id)}">
        <div class="avatar" style="box-shadow:0 0 0 2px var(--panel),0 0 0 3.5px ${color(a.status)}">${esc(a.name.split(/\s+/).filter((w) => /^[A-Z]/.test(w)).map((w) => w[0]).join('').slice(0, 2))}</div>
        ${last && a.status !== 'idle' ? `<div class="bubble">${esc(last.text)}</div>` : ''}
        <div class="name">${esc(a.name)}</div><div class="st">${a.planned ? 'Coming soon' : esc(a.status)}</div></div>`;
    }).join('')}</div></div>`).join('');
  $('#team').innerHTML = S.agents.filter((a) => !a.planned).map((a) =>
    `<li data-id="${esc(a.id)}"><i class="dot" style="background:${color(a.status)}"></i><div>${esc(a.name)}<small>${esc(a.status)}</small></div></li>`).join('');
  if (!S.feed.length && S.cleared_at) $('#feed').innerHTML = '<li class="muted">Cleared. New activity shows here.</li>';
  if (S.feed.length)
    $('#feed').innerHTML = S.feed.slice().reverse().map((f) => {
      const a = S.agents.find((x) => x.id === f.agent);
      return `<li><time>${hhmm(f.at)}</time><b>${esc(a ? a.name : f.agent || '')}</b> ${esc(f.text)}</li>`;
    }).join('');
  renderDetail();
  aiTotal(S.tickets);
  if ($('#board').open) renderBoard();
}
function renderDetail() {
  const a = S.agents.find((x) => x.id === selected);
  if (!a) return;
  $('#detail').innerHTML = `<b>${esc(a.name)}</b><p>${esc(a.role)}</p><p>Status: <b style="color:${color(a.status)}">${esc(a.status)}</b></p>
    <div class="muted">Recent activity</div><ul>${a.activity.slice().reverse().map((x) => `<li>${hhmm(x.at)} ${esc(x.text)}</li>`).join('') || '<li>Nothing yet.</li>'}</ul>`;
}
const COLS = [
  ['To do', ['new', 'triaged']],
  ['In progress', ['in_progress', 'waiting_on_user', 'escalated']],
  ['Done', ['resolved', 'closed']],
];
// AI tokens and cost used on tickets (all agent runs), per ticket and in total at the top of the page
const kTok = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
const aiUse = (t) => t.ai_usage ? `<div class="meta" title="${t.ai_usage.runs} AI run(s): ${t.ai_usage.input + t.ai_usage.output} new in/out, ${t.ai_usage.cache_read + t.ai_usage.cache_write} cached">AI used: ${kTok(t.ai_usage.tokens)} tokens · $${t.ai_usage.cost_usd.toFixed(2)} · ${t.ai_usage.runs} run${t.ai_usage.runs === 1 ? '' : 's'}</div>` : '';
function aiTotal(tickets) {
  const el = document.getElementById('ai-total'); if (!el) return;
  const u = (tickets || []).map((t) => t.ai_usage).filter(Boolean), tok = u.reduce((n, x) => n + x.tokens, 0), usd = u.reduce((n, x) => n + x.cost_usd, 0);
  el.textContent = u.length ? `${kTok(tok)} tokens · $${usd.toFixed(2)}` : '0 tokens';
  el.title = `AI used on ${u.length} ticket(s) so far, ${u.reduce((n, x) => n + x.runs, 0)} agent run(s). Cost is Claude's estimate at API prices.`;
}
function steps(t) {
  const subs = S.tickets.filter((x) => x.parent === t.id).sort((a, b) => a.step - b.step);
  if (!subs.length) return '';
  const done = subs.filter((x) => ['resolved', 'closed'].includes(x.status)).length;
  return `<div class="meta">Subtasks ${done}/${subs.length}</div><ol class="subs">${subs.map((x) =>
    `<li class="${['resolved', 'closed'].includes(x.status) ? 'ok' : x.status}">${esc(x.summary.replace(/^\[\d+\/\d+\] /, ''))} <span class="muted">· ${esc(x.assignee)}</span>${x.approval_needed ? ' · needs approval' : ''}</li>`).join('')}</ol>`;
}
// "Clear all" hides what was on the board; a ticket (or one of its steps) that changes after that shows again
let showCleared = false;
const isCleared = (t) => !!S.cleared_at && t.updated_at <= S.cleared_at && !S.tickets.some((x) => x.parent === t.id && x.updated_at > S.cleared_at);
$('#show-cleared').onclick = () => { showCleared = !showCleared; renderBoard(); };
function renderBoard() {
  const main = S.tickets.filter((t) => t.type !== 'subtask'), hidden = main.filter(isCleared).length;
  $('#show-cleared').hidden = !hidden;
  $('#show-cleared').textContent = showCleared ? 'Hide cleared tickets' : `Show cleared tickets (${hidden})`;
  $('#board-cols').innerHTML = COLS.map(([title, sts]) => {
    const ts = main.filter((t) => sts.includes(t.status) && (showCleared || !isCleared(t)));
    return `<div class="col"><h4>${title} ${ts.length}</h4>${ts.map((t) => `<div class="card ${esc(t.priority)}"><b>${esc(t.id)}</b> ${esc(t.summary)}
      <div class="meta">${esc(t.priority)} · ${esc(t.category)} · ${esc(t.status.replace(/_/g, ' '))} · ${esc(t.assignee)}</div>
      ${steps(t)}${aiUse(t)}${t.approval_needed ? '<div class="flag">Needs human approval</div>' : ''}</div>`).join('') || '<span class="muted">—</span>'}</div>`;
  }).join('');
}
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-id]');
  if (el) { selected = el.dataset.id; render(); }
});
$('#btn-board').onclick = () => { $('#board').showModal(); renderBoard(); };
$('#close-board').onclick = () => $('#board').close();

const post = (ev) => fetch('/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ev) });
$('#btn-demo').onclick = async () => {
  const steps = [
    { type: 'status', agent: 'help-desk-triage', status: 'briefing', text: '"Outlook keeps saying Working offline" from sam@contoso.com' },
    { type: 'status', agent: 'help-desk-triage', status: 'briefing', text: 'Triage: email-calendar, P3, one user' },
    { type: 'status', agent: 'help-desk-lead', status: 'working', text: 'KB search: outlook offline' },
    { type: 'status', agent: 'help-desk-tech', status: 'briefing', text: 'Assigned DEMO ticket: Outlook offline' },
    { type: 'status', agent: 'help-desk-tech', status: 'working', text: 'Runbook: Outlook not syncing, step 2' },
    { type: 'status', agent: 'help-desk-tech', status: 'reporting', text: 'Fixed: Working Offline toggle was on' },
    { type: 'status', agent: 'help-desk-lead', status: 'reporting', text: 'Asked Sam to confirm; KB article updated' },
    { type: 'status', agent: 'help-desk-tech', status: 'done', text: 'Ticket resolved' },
    { type: 'status', agent: 'help-desk-lead', status: 'done', text: 'Ticket resolved, waiting on user confirmation' },
    { type: 'status', agent: 'main', status: 'idle', text: 'Waiting for the next request' },
  ];
  const off = async () => { try { return (await (await fetch('/chat/api/demos')).json()).off; } catch { return false; } }; // "Stop demos" in the 3D office
  for (const s of steps) { if (await off()) { $('#btn-demo').textContent = 'Demos are off'; setTimeout(() => { $('#btn-demo').textContent = 'Play demo'; }, 4000); break; } await post(s); await new Promise((r) => setTimeout(r, 1200)); }
};

function connect() {
  const es = new EventSource('/api/stream');
  let version = ''; // reload after an update, so an open page never keeps old buttons
  es.addEventListener('version', (m) => { if (version && version !== m.data) location.reload(); version = m.data; });
  es.onopen = () => { $('#live').textContent = '● Live'; $('#live').classList.add('on'); };
  es.onmessage = (m) => { S = JSON.parse(m.data); render(); };
  es.onerror = () => { $('#live').textContent = '● Reconnecting'; $('#live').classList.remove('on'); };
}
connect();
