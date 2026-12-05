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

  const nice = (id) => String(id).replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()).replace(/\b(it|ai)\b/gi, (w) => w.toUpperCase()).replace(/\bopenai\b/i, 'OpenAI');
  const led = (id, cls) => { $(id).className = 'led' + (cls ? ' ' + cls : ''); };
  function renderRail() {
    $('meta-roles').textContent = `${S.agents.length} agents`;
    led('led-roles', 'ok');
    const vendor = S.servers.filter((s) => !s.builtIn), on = vendor.filter((s) => s.enabled);
    const missing = on.filter((s) => s.keys?.some((k) => !k.set));
    $('meta-mcp').textContent = `${on.length} of ${vendor.length} vendor servers on`;
    led('led-mcp', missing.length ? 'warn' : 'ok');
    led('led-access', 'ok'); led('led-rules', 'ok'); led('led-guards', 'ok');
    const a = S.ai;
    $('meta-ai').textContent = a.provider === 'claude' ? 'Claude' : nice(a.provider);
    led('led-ai', a.provider === 'claude' ? (a.claudeSignedIn ? 'ok' : 'bad') : a.problem ? 'bad' : 'ok');
    const unset = S.keys.filter((k) => !k.set).length;
    $('meta-keys').textContent = `${S.keys.length - unset} set, ${unset} not set`;
    led('led-keys', '');
  }
  function renderRoles() {
    const cur = $('roleSel').value || S.agents[0]?.name;
    $('roleSel').innerHTML = S.agents.map((a) => `<option value="${esc(a.name)}"${a.name === cur ? ' selected' : ''}>${esc(nice(a.name))}</option>`).join('');
    const a = S.agents.find((x) => x.name === $('roleSel').value);
    if (!a) return;
    $('roleDesc').value = a.description;
    $('roleModel').innerHTML = opts(S.models, a.model);
    $('roleEffort').innerHTML = opts(['', ...S.efforts], a.effort);
    $('roleBody').value = a.body;
    $('roleTools').textContent = a.tools || 'none';
    $('roleToolsSum').textContent = `Tools this agent can use (${a.tools ? a.tools.split(',').length : 0})`;
  }
  const state = (ok, on, off) => `<span class="state"><span class="led ${ok ? 'ok' : 'warn'}"></span>${ok ? on : off}</span>`;
  function renderServers() {
    $('serverList').innerHTML = S.servers.map((s) => `
      <div class="unit${s.builtIn ? ' builtin' : ''}">
        <div><span class="name">${esc(s.name)}</span> ${s.builtIn ? '' : state(s.enabled, 'On', 'Off')}</div>
        <div class="meta">${s.builtIn ? 'Part of the team. Always on.' : esc(s.vendor)}${s.where ? ` <code>${esc(s.where)}</code>` : ''}
          ${s.keys?.length ? `<br>${s.keys.map((k) => `${esc(k.key)} ${state(k.set, 'set', 'not set')}`).join(' &nbsp; ')}` : ''}
          ${s.auth ? `<br>${esc(s.auth)}` : ''}</div>
        ${s.builtIn ? '' : `<div class="btns"><button class="plain" data-toggle="${esc(s.name)}" data-on="${s.enabled ? '0' : '1'}">${s.enabled ? 'Switch off' : 'Switch on'}</button>${s.removable ? `<button class="plain danger" data-remove="${esc(s.name)}">Remove</button>` : ''}</div>`}
      </div>`).join('');
    $('addRoles').innerHTML = S.roles.map((r) => `<label><input type="checkbox" value="${esc(r.id)}"> ${esc(r.name)}</label>`).join('');
  }
  const LEVEL = { none: 'None', viewer: 'Viewer', editor: 'Editor', lead: 'Lead' };
  function renderAccess() {
    const servers = S.servers.filter((s) => !s.builtIn);
    const head = `<tr><th scope="col"><span class="sr">Agent</span></th>${servers.map((s) => `<th scope="col" class="${s.enabled ? '' : 'off'}">${esc(s.name)}</th>`).join('')}</tr>`;
    const rows = S.agents.map((a) => `<tr><th scope="row">${esc(nice(a.name))}</th>${servers.map((s) => {
      const lvl = s.access[a.name] || 'none';
      return `<td class="${s.enabled ? '' : 'gone'}"><select class="port ${esc(lvl)}" data-server="${esc(s.name)}" data-agent="${esc(a.name)}" aria-label="${esc(nice(a.name))} on ${esc(s.name)}">${S.levels.map((l) => `<option value="${esc(l)}"${l === lvl ? ' selected' : ''}>${esc(LEVEL[l] || l)}</option>`).join('')}</select></td>`;
    }).join('')}</tr>`).join('');
    $('accessTable').innerHTML = `<thead>${head}</thead><tbody>${rows}</tbody>`;
  }
  function renderRules() {
    const field = (r) => {
      const id = 'rule-' + r.key;
      const input = r.type === 'bool' ? `<select id="${id}"><option value="false"${r.value === 'true' ? '' : ' selected'}>Off</option><option value="true"${r.value === 'true' ? ' selected' : ''}>On</option></select>`
        : r.type === 'select' ? `<select id="${id}">${opts(r.options, r.value || r.options[0])}</select>`
        : `<input id="${id}" ${r.type === 'number' ? 'inputmode="numeric"' : ''} value="${esc(r.value)}">`;
      return `<div class="rail-row"><label for="${id}">${esc(r.label)}</label><div class="ctl">${input}</div>
        <div class="btn"><button class="plain" data-rule="${esc(r.key)}">Save</button></div>
        <p class="help">${esc(r.help || r.key)}${r.restart ? ' <span class="restart">Needs a restart.</span>' : ''}</p></div>`;
    };
    const groups = [...new Set(S.rules.map((r) => r.group))];
    $('ruleList').innerHTML = groups.map((g) => `<div class="bank"><h3>${esc(g)}</h3><div class="rows">${S.rules.filter((r) => r.group === g).map(field).join('')}</div></div>`).join('');
  }
  function renderAi() {
    const a = S.ai;
    $('aiProv').innerHTML = a.providers.map((p) => `<option value="${esc(p)}"${p === a.provider ? ' selected' : ''}>${esc(p === 'claude' ? 'Claude' : nice(p))}</option>`).join('');
    $('aiModel').value = a.model; $('aiFast').value = a.modelFast; $('aiBase').value = a.baseUrl;
    $('aiStatus').innerHTML = a.provider === 'claude'
      ? state(a.claudeSignedIn, 'Claude is signed in on the server.', 'Claude has no token or API key on the server yet. Add CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY under Keys.')
      : a.problem ? state(false, '', esc(a.problem)) : state(a.keySet, 'Ready. The API key is set.', 'The API key is not set yet. Add VIT_AI_API_KEY under Keys.');
  }
  function renderKeys() {
    $('keyTable').innerHTML = `<thead><tr><th>Key</th><th>Status</th><th>Replace with</th><th></th></tr></thead><tbody>${S.keys.map((k) => `
      <tr><td class="k" title="${esc(k.help)}">${esc(k.key)}</td><td>${state(k.set, 'Set', 'Not set')}</td>
      <td><input type="password" autocomplete="off" data-keyval="${esc(k.key)}" placeholder="Paste a new value" aria-label="New value for ${esc(k.key)}"></td>
      <td><button class="plain" data-key="${esc(k.key)}">Save key</button></td></tr>`).join('')}</tbody>`;
  }

  async function load(first = true) {
    const r = await fetch('/api/settings', { cache: 'no-store' });
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (!r.ok || j.error) { $('loadMsg').textContent = j.error || `Could not load settings (HTTP ${r.status}).`; return; }
    S = j;
    $('loadMsg').hidden = true;
    renderRoles(); renderServers(); renderAccess(); renderRules(); renderAi(); renderKeys(); renderRail();
    if (first) $('rulesText').value = S.teamRules;
  }

  // tabs, remembered in the address (#mcp, #keys…)
  const tabs = [...document.querySelectorAll('nav.rail button')];
  function show(id) {
    if (!tabs.some((b) => b.dataset.tab === id)) id = 'roles';
    for (const b of tabs) { b.classList.toggle('on', b.dataset.tab === id); b.setAttribute('aria-selected', String(b.dataset.tab === id)); }
    for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== id;
  }
  for (const b of tabs) b.addEventListener('click', () => { history.replaceState(null, '', '#' + b.dataset.tab); show(b.dataset.tab); });
  window.addEventListener('hashchange', () => show(location.hash.slice(1)));
  show(location.hash.slice(1));
  window.addEventListener('load', () => window.scrollTo(0, 0));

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
    const s = e.target.closest('select'); if (s) s.className = 'port ' + s.value; if (s) post('access', { server: s.dataset.server, agent: s.dataset.agent, level: s.value });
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
