{
  // Settings page: reads /api/settings and posts each change to /api/settings/<action>.
  // Every value from the server is shown as text (escaped), never as markup.
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const opts = (list, sel) => list.map((v) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(v)}</option>`).join('');
  let S = null;
  let restartWhy = new Set();

  function toast(msg, bad = false) {
    const t = $('toast');
    t.textContent = msg;
    t.className = bad ? 'bad' : '';
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.hidden = true; }, bad ? 9000 : 6000);
  }
  async function post(action, body) {
    try {
      const r = await fetch(`/api/settings/${action}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-vit-settings': '1' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
      if (!r.ok || j.error) { toast(j.error || `HTTP ${r.status}`, true); return null; }
      const lines = [`Saved: ${j.detail || 'done'}`];
      if (j.ticket) lines.push(`Logged on ${j.ticket}.`);
      if (j.installed && !j.installed.ok) lines.push('Reinstalling the agents had a problem:\n' + j.installed.output);
      else if (j.installed) lines.push('Agents reinstalled: the next run uses this.');
      if (j.note) lines.push(j.note);
      if (j.problem) lines.push('Note: ' + j.problem);
      toast(lines.join('\n'), j.ok === false);
      if (j.restart) { restartWhy.add(j.detail); showRestart(); }
      await load(false);
      return j;
    } catch (e) { toast('Could not save: ' + e.message, true); return null; }
  }
  function showRestart() {
    if (!S?.canRestart || !restartWhy.size) return;
    $('restartWhy').textContent = [...restartWhy].join('; ');
    $('restartBanner').hidden = false;
  }

  function renderRoles() {
    const cur = $('roleSel').value || S.agents[0]?.name;
    $('roleSel').innerHTML = S.agents.map((a) => `<option value="${esc(a.name)}"${a.name === cur ? ' selected' : ''}>${esc(a.name)}</option>`).join('');
    const a = S.agents.find((x) => x.name === $('roleSel').value);
    if (!a) return;
    $('roleDesc').value = a.description;
    $('roleModel').innerHTML = opts(S.models, a.model);
    $('roleEffort').innerHTML = opts(['', ...S.efforts], a.effort);
    $('roleBody').value = a.body;
    $('roleTools').textContent = a.tools || 'none';
  }
  function renderServers() {
    $('serverList').innerHTML = S.servers.map((s) => `
      <div class="card"><div class="switch"><div><h3>${esc(s.name)} <span class="pill ${s.enabled ? 'ok' : 'off'}">${s.builtIn ? 'built in' : s.enabled ? 'on' : 'off'}</span></h3>
      <div class="small muted">${esc(s.vendor)}${s.where ? ' · <code>' + esc(s.where) + '</code>' : ''}</div>
      ${s.keys?.length ? `<div class="small">Keys: ${s.keys.map((k) => `${esc(k.key)} <span class="pill ${k.set ? 'ok' : 'off'}">${k.set ? 'set' : 'not set'}</span>`).join(' ')}</div>` : ''}
      ${s.auth ? `<div class="small muted">${esc(s.auth)}</div>` : ''}</div>
      ${s.builtIn ? '' : `<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="plain" data-toggle="${esc(s.name)}" data-on="${s.enabled ? '0' : '1'}">${s.enabled ? 'Switch off' : 'Switch on'}</button>${s.removable ? `<button class="plain danger" data-remove="${esc(s.name)}">Remove</button>` : ''}</div>`}
      </div></div>`).join('');
    $('addRoles').innerHTML = S.roles.map((r) => `<label style="margin:0;color:var(--text)"><input type="checkbox" value="${esc(r.id)}" style="width:auto"> ${esc(r.name)}</label>`).join('');
  }
  function renderAccess() {
    const servers = S.servers.filter((s) => !s.builtIn);
    const head = `<tr><th class="sticky">Agent</th>${servers.map((s) => `<th>${esc(s.name)}${s.enabled ? '' : ' <span class="pill off">off</span>'}</th>`).join('')}</tr>`;
    const rows = S.agents.map((a) => `<tr><td class="sticky">${esc(a.name)}</td>${servers.map((s) => `<td><select data-server="${esc(s.name)}" data-agent="${esc(a.name)}" aria-label="${esc(a.name)} on ${esc(s.name)}">${opts(S.levels, s.access[a.name] || 'none')}</select></td>`).join('')}</tr>`).join('');
    $('accessTable').innerHTML = `<thead>${head}</thead><tbody>${rows}</tbody>`;
  }
  function renderRules() {
    const field = (r) => {
      const id = 'rule-' + r.key;
      const input = r.type === 'bool' ? `<select id="${id}">${opts(['false', 'true'], r.value === 'true' ? 'true' : 'false')}</select>`
        : r.type === 'select' ? `<select id="${id}">${opts(r.options, r.value || r.options[0])}</select>`
        : `<input id="${id}" ${r.type === 'number' ? 'inputmode="numeric"' : ''} value="${esc(r.value)}">`;
      return `<div class="card"><span class="pill">${esc(r.group)}</span>${r.restart ? ' <span class="pill off">needs restart</span>' : ''}
        <label for="${id}" style="color:var(--text);font-size:15px">${esc(r.label)}</label>${input}
        <p class="small muted">${esc(r.help || r.key)}</p><button class="plain" data-rule="${esc(r.key)}">Save</button></div>`;
    };
    $('ruleList').innerHTML = S.rules.map(field).join('');
  }
  function renderAi() {
    const a = S.ai;
    $('aiProv').innerHTML = opts(a.providers, a.provider);
    $('aiModel').value = a.model; $('aiFast').value = a.modelFast; $('aiBase').value = a.baseUrl;
    $('aiStatus').textContent = a.provider === 'claude'
      ? (a.claudeSignedIn ? '✓ Claude is signed in on the server.' : '⚠ Claude has no token or API key on the server yet (Keys: CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY).')
      : a.problem ? '⚠ ' + a.problem : `✓ Ready. API key ${a.keySet ? 'set' : 'not set'}.`;
  }
  function renderKeys() {
    $('keyTable').innerHTML = `<thead><tr><th>Key</th><th>Status</th><th>New value</th><th></th></tr></thead><tbody>${S.keys.map((k) => `
      <tr><td title="${esc(k.help)}">${esc(k.key)}</td><td><span class="pill ${k.set ? 'ok' : 'off'}">${k.set ? 'set' : 'not set'}</span></td>
      <td><input type="password" autocomplete="off" data-keyval="${esc(k.key)}" placeholder="paste to replace" style="min-width:220px"></td>
      <td><button class="plain" data-key="${esc(k.key)}">Save</button></td></tr>`).join('')}</tbody>`;
  }

  async function load(first = true) {
    const r = await fetch('/api/settings', { cache: 'no-store' });
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (!r.ok || j.error) { $('loadMsg').textContent = j.error || `Could not load settings (HTTP ${r.status}).`; return; }
    S = j;
    $('loadMsg').hidden = true;
    renderRoles(); renderServers(); renderAccess(); renderRules(); renderAi(); renderKeys();
    if (first) $('rulesText').value = S.teamRules;
  }

  // tabs, remembered in the address (#mcp, #keys…)
  const tabs = [...document.querySelectorAll('nav.tabs button')];
  function show(id) {
    if (!tabs.some((b) => b.dataset.tab === id)) id = 'roles';
    for (const b of tabs) b.classList.toggle('on', b.dataset.tab === id);
    for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== id;
  }
  for (const b of tabs) b.addEventListener('click', () => { location.hash = b.dataset.tab; show(b.dataset.tab); });
  window.addEventListener('hashchange', () => show(location.hash.slice(1)));
  show(location.hash.slice(1));

  $('roleSel').addEventListener('change', renderRoles);
  $('roleSave').addEventListener('click', () => post('agent', { name: $('roleSel').value, description: $('roleDesc').value, model: $('roleModel').value, effort: $('roleEffort').value || undefined, body: $('roleBody').value }));
  $('rulesSave').addEventListener('click', () => post('rules', { text: $('rulesText').value }));
  $('serverList').addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.toggle) post('server-enabled', { name: t.dataset.toggle, enabled: t.dataset.on === '1' });
    if (t.dataset.remove && confirmBox(`Remove ${t.dataset.remove}?`, t)) post('server-remove', { name: t.dataset.remove });
  });
  // a second click confirms (the page can't use confirm())
  function confirmBox(msg, btn) {
    if (btn.dataset.armed) return true;
    btn.dataset.armed = '1'; const old = btn.textContent; btn.textContent = 'Click again to remove';
    setTimeout(() => { delete btn.dataset.armed; btn.textContent = old; }, 4000);
    toast(msg + ' Click again to confirm.');
    return false;
  }
  $('addServer').addEventListener('click', async () => {
    const where = $('addWhere').value.trim();
    const roles = [...document.querySelectorAll('#addRoles input:checked')].map((x) => x.value);
    const key = $('addKeyName').value.trim();
    const j = await post('server-add', { name: $('addName').value, vendor: $('addVendor').value, roles, oauth: $('addOauth').checked,
      ...(/^https?:\/\//.test(where) ? { url: where } : { command: where }), keys: key ? [{ key, value: $('addKeyVal').value }] : [] });
    if (j) { for (const id of ['addName', 'addVendor', 'addWhere', 'addKeyName', 'addKeyVal']) $(id).value = ''; }
  });
  $('accessTable').addEventListener('change', (e) => {
    const s = e.target.closest('select'); if (s) post('access', { server: s.dataset.server, agent: s.dataset.agent, level: s.value });
  });
  $('ruleList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-rule]'); if (b) post('rule', { key: b.dataset.rule, value: $('rule-' + b.dataset.rule).value });
  });
  $('aiSave').addEventListener('click', () => post('ai', { provider: $('aiProv').value, model: $('aiModel').value, modelFast: $('aiFast').value, baseUrl: $('aiBase').value }));
  $('keyTable').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-key]'); if (!b) return;
    const input = document.querySelector(`input[data-keyval="${CSS.escape(b.dataset.key)}"]`);
    if (!input.value) { toast('Paste the new value first.', true); return; }
    const j = await post('key', { key: b.dataset.key, value: input.value });
    input.value = '';
    if (j) { restartWhy.add(`${b.dataset.key} replaced`); showRestart(); }
  });
  $('restartBtn').addEventListener('click', async () => {
    const j = await post('restart', {});
    if (j?.ok) { $('restartBanner').hidden = true; restartWhy = new Set(); setTimeout(() => location.reload(), 30000); }
  });

  load().catch((e) => { $('loadMsg').textContent = 'Could not load settings: ' + e.message; });
}
