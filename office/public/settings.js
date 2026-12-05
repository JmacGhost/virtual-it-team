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
  const tag = (cls, text) => `<span class="tag ${cls}">${esc(text)}</span>`;
  const dot = (ok, on, off) => `<span class="dot${ok ? ' ok' : ''}">${ok ? on : off}</span>`;
  const TITLES = { roles: 'Roles', access: 'Access', mcp: 'Tools', guards: 'Guard rails', rules: 'Team rules', ai: 'AI engine', keys: 'Keys' };
  function renderRail() {
    const vendor = S.servers.filter((s) => !s.builtIn), on = vendor.filter((s) => s.enabled);
    const missing = on.filter((s) => s.keys?.some((k) => !k.set));
    // badges only count things that need attention, like Shadow Manager's menu
    $('meta-roles').textContent = '';
    $('meta-mcp').textContent = missing.length || '';
    const a = S.ai;
    const aiBad = a.provider === 'claude' ? !a.claudeSignedIn : !!a.problem || !a.keySet;
    $('meta-ai').textContent = aiBad ? '!' : '';
    const unset = S.keys.filter((k) => !k.set).length;
    $('meta-keys').textContent = '';
    $('mcpMeta').innerHTML = `${on.length} of ${vendor.length} vendor servers on${missing.length ? `<br>${missing.length} missing a key` : ''}`;
    $('keysMeta').innerHTML = `${S.keys.length - unset} set<br>${unset} not set`;
    const busy = S.busy || [];
    $('teamStatus').textContent = busy.length ? `${busy.map(nice).join(', ')} working` : `${S.agents.length} agents, team idle`;
    $('teamStatus').classList.toggle('busy', busy.length > 0);
  }
  function renderRoles() {
    const cur = $('roleSel').value || S.agents[0]?.name;
    $('roleSel').innerHTML = S.agents.map((a) => `<option value="${esc(a.name)}"${a.name === cur ? ' selected' : ''}>${esc(nice(a.name))}</option>`).join('');
    $('agentList').innerHTML = S.agents.map((a) => `<button type="button" data-agent="${esc(a.name)}" aria-pressed="${a.name === cur}">${esc(nice(a.name))}<span>${esc(a.description)}</span></button>`).join('');
    const a = S.agents.find((x) => x.name === $('roleSel').value);
    if (!a) return;
    $('roleName').textContent = nice(a.name);
    $('roleModelTag').textContent = [a.model, a.effort].filter(Boolean).join(', ');
    $('roleDesc').value = a.description;
    $('roleModel').innerHTML = opts(S.models, a.model);
    $('roleEffort').innerHTML = opts(['', ...S.efforts], a.effort);
    $('roleBody').value = a.body;
    $('roleTools').textContent = a.tools || 'none';
    $('roleToolsSum').textContent = `Tools this agent can use (${a.tools ? a.tools.split(',').length : 0})`;
  }
  function renderServers() {
    $('serverList').innerHTML = S.servers.map((s) => `
      <tr><td><b>${esc(s.name)}</b> ${s.builtIn ? tag('info', 'Built in') : ''}
          <span class="where">${s.builtIn ? 'Part of the team. Always on.' : esc(s.vendor)}${s.where ? `, ${esc(s.where)}` : ''}${s.auth ? `, ${esc(s.auth)}` : ''}</span></td>
        <td><div class="keys">${s.keys?.length ? s.keys.map((k) => tag(k.set ? 'ok' : 'warn', `${k.key} ${k.set ? 'set' : 'not set'}`)).join('') : '<span class="sub">None</span>'}</div></td>
        <td>${s.builtIn ? tag('ok', 'On') : `<label class="switch"><input type="checkbox" data-toggle="${esc(s.name)}"${s.enabled ? ' checked' : ''} aria-label="${esc(s.name)} on"><i></i></label>`}</td>
        <td class="end">${s.removable ? `<button class="btn danger" data-remove="${esc(s.name)}">Remove</button>` : ''}</td></tr>`).join('');
    const picked = new Set([...document.querySelectorAll('#addRoles input:checked')].map((x) => x.value));
    $('addRoles').innerHTML = S.roles.map((r) => `<label><input type="checkbox" value="${esc(r.id)}"${picked.has(r.id) ? ' checked' : ''}> ${esc(r.name)}</label>`).join('');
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
      return `<div class="rule"><label for="${id}">${esc(r.label)}</label><div>${input}</div>
        <button class="btn" data-rule="${esc(r.key)}">Save</button>
        <p class="help">${esc(r.help || r.key)}${r.restart ? ' ' + tag('warn', 'Needs a restart') : ''}</p></div>`;
    };
    const groups = [...new Set(S.rules.map((r) => r.group))];
    $('ruleList').innerHTML = groups.map((g) => `<div class="panel"><h3>${esc(g)}</h3>${S.rules.filter((r) => r.group === g).map(field).join('')}</div>`).join('');
  }
  function renderAi() {
    const a = S.ai;
    $('aiProv').innerHTML = a.providers.map((p) => `<option value="${esc(p)}"${p === a.provider ? ' selected' : ''}>${esc(p === 'claude' ? 'Claude' : nice(p))}</option>`).join('');
    $('aiModel').value = a.model; $('aiFast').value = a.modelFast; $('aiBase').value = a.baseUrl;
    $('aiStatus').innerHTML = a.provider === 'claude'
      ? dot(a.claudeSignedIn, 'Claude is signed in on the server', 'No Claude token or API key yet: add CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY under Keys')
      : a.problem ? dot(false, '', esc(a.problem)) : dot(a.keySet, 'Ready: the API key is set', 'The API key is not set yet: add VIT_AI_API_KEY under Keys');
  }
  const KEY_GROUPS = [
    ['ai', 'AI sign-in', 'Lets the agents use Claude, OpenAI, Gemini or Azure OpenAI.'],
    ['mcp', 'MCP server keys', 'Used by the vendor MCP servers under Tools.'],
    ['api', 'Connections and API keys', 'Service desk, identity, chat, email and the other systems the team connects to.'],
    ['custom', 'Other keys', 'Keys you added yourself.'],
  ];
  function renderKeys() {
    const row = (k) => `<tr><td><span class="k">${esc(k.key)}</span>${k.for ? `<div class="sub">${esc(k.for)}</div>` : ''}${k.help ? `<div class="sub" title="${esc(k.help)}">${esc(k.help.length > 140 ? k.help.slice(0, 137) + '…' : k.help)}</div>` : ''}</td><td>${k.set ? tag('ok', 'Set') : tag('warn', 'Not set')}</td>
      <td><input type="password" autocomplete="off" data-keyval="${esc(k.key)}" placeholder="Paste a new value" aria-label="New value for ${esc(k.key)}"></td>
      <td class="end"><button class="btn" data-key="${esc(k.key)}">Save key</button>${k.group === 'custom' ? ` <button class="btn danger" data-keyremove="${esc(k.key)}">Remove</button>` : ''}</td></tr>`;
    $('keyGroups').innerHTML = KEY_GROUPS.map(([g, title, about]) => {
      const list = S.keys.filter((k) => (k.group || 'api') === g);
      if (!list.length && g !== 'custom') return '';
      const set = list.filter((k) => k.set).length;
      // MCP keys are many: group them under each vendor, without the repeated help text
      const rows = g === 'mcp'
        ? [...new Set(list.map((k) => k.for))].sort().map((v) => `<tr class="grp"><th colspan="4" scope="rowgroup">${esc(v)}</th></tr>${list.filter((k) => k.for === v).map((k) => row({ ...k, for: '', help: '' })).join('')}`).join('')
        : list.map(row).join('');
      return `<div class="panel"><h3>${esc(title)} <span class="sub" style="font-weight:400">${set} of ${list.length} set</span></h3>
        <div class="body"><p class="note">${esc(about)}</p></div>
        ${list.length ? `<div class="wrap"><table class="keyTable"><thead><tr><th>Key</th><th>Status</th><th>Replace with</th><th><span class="sr">Save</span></th></tr></thead><tbody>${rows}</tbody></table></div>`
          : '<div class="body"><p class="note">None yet. Add one below.</p></div>'}</div>`;
    }).join('');
  }

  async function load(first = true) {
    const r = await fetch('/api/settings', { cache: 'no-store' });
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (!r.ok || j.error) { $('loadMsg').textContent = j.error || `Could not load settings (HTTP ${r.status}).`; return; }
    S = j;
    $('loadMsg').hidden = true;
    renderRoles(); renderServers(); renderAccess(); renderRules(); renderAi(); renderKeys(); renderRail();
    // the address names a section (#keys); the browser would jump to it, under the top bar
    if (first) { $('rulesText').value = S.teamRules; requestAnimationFrame(() => setTimeout(() => window.scrollTo(0, 0), 30)); }
  }

  // tabs, remembered in the address (#mcp, #keys…)
  const tabs = [...document.querySelectorAll('nav.rail button')];
  function show(id) {
    if (!tabs.some((b) => b.dataset.tab === id)) id = 'roles';
    for (const b of tabs) { b.classList.toggle('on', b.dataset.tab === id); b.setAttribute('aria-selected', String(b.dataset.tab === id)); }
    for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== id;
    $('pageTitle').textContent = TITLES[id] || 'Settings';
    window.scrollTo(0, 0);
  }
  for (const b of tabs) b.addEventListener('click', () => { history.replaceState(null, '', '#' + b.dataset.tab); show(b.dataset.tab); });
  window.addEventListener('hashchange', () => show(location.hash.slice(1)));
  show(location.hash.slice(1));
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  window.addEventListener('load', () => window.scrollTo(0, 0));

  $('roleSel').addEventListener('change', renderRoles);
  $('agentList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-agent]'); if (!b) return;
    $('roleSel').value = b.dataset.agent; renderRoles();
  });
  $('serverList').addEventListener('change', (e) => {
    const t = e.target.closest('input[data-toggle]'); if (t) post('server-enabled', { name: t.dataset.toggle, enabled: t.checked });
  });
  $('roleSave').addEventListener('click', () => post('agent', { name: $('roleSel').value, description: $('roleDesc').value, model: $('roleModel').value, effort: $('roleEffort').value || undefined, body: $('roleBody').value }));
  $('rulesSave').addEventListener('click', () => post('rules', { text: $('rulesText').value }));
  $('serverList').addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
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
  $('keyGroups').addEventListener('click', async (e) => {
    const rm = e.target.closest('button[data-keyremove]');
    if (rm) { if (confirmBox(`Remove ${rm.dataset.keyremove} and its value?`, rm)) post('key-remove', { key: rm.dataset.keyremove }); return; }
    const b = e.target.closest('button[data-key]'); if (!b) return;
    const input = document.querySelector(`input[data-keyval="${CSS.escape(b.dataset.key)}"]`);
    if (!input.value) { toast('Paste the new value first.', true); return; }
    const j = await post('key', { key: b.dataset.key, value: input.value });
    input.value = '';
    if (j) { restartWhy.add(`${b.dataset.key} replaced`); showRestart(); }
  });
  $('addKey').addEventListener('click', async () => {
    const j = await post('key-add', { key: $('newKeyName').value, note: $('newKeyNote').value, value: $('newKeyVal').value });
    $('newKeyVal').value = '';
    if (j) { $('newKeyName').value = ''; $('newKeyNote').value = ''; restartWhy.add('new key added'); showRestart(); }
  });
  $('restartBtn').addEventListener('click', async () => {
    const j = await post('restart', {});
    if (j?.ok) { $('restartBanner').hidden = true; restartWhy = new Set(); setTimeout(() => location.reload(), 30000); }
  });

  load().catch((e) => { $('loadMsg').textContent = 'Could not load settings: ' + e.message; });
}
