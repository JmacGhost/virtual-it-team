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
      const lines = [j.ok === false ? j.detail : `Saved: ${j.detail || 'done'}`];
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
    renderRail();
  }

  const nice = (id) => String(id).replace(/help-desk/gi, 'helpdesk').replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()).replace(/\b(it|ai)\b/gi, (w) => w.toUpperCase()).replace(/\bopenai\b/i, 'OpenAI');
  const tag = (cls, text) => `<span class="tag ${cls}">${esc(text)}</span>`;
  const dot = (ok, on, off) => `<span class="dot${ok ? ' ok' : ''}">${ok ? on : off}</span>`;
  const TITLES = { setup: 'Setup', apps: 'Apps and owners', chat: 'Chat', restart: 'Update & restart', roles: 'Roles', access: 'Access', mcp: 'Tools', guards: 'Guard rails', rules: 'Team rules', ai: 'AI engine', signin: 'Sign-in', accounts: 'Accounts', keys: 'API keys & MCP servers' };
  const doneSteps = () => { try { return JSON.parse(localStorage.getItem('vitSetupDone') || '{}'); } catch { return {}; } };
  document.addEventListener('click', (e) => {
    const o = e.target.closest('[data-open]');
    if (o) { history.replaceState(null, '', '#' + o.dataset.open); show(o.dataset.open); return; }
    const b = e.target.closest('.donebtn'); if (!b) return;
    const d = doneSteps(); d[b.dataset.step] = !d[b.dataset.step]; localStorage.setItem('vitSetupDone', JSON.stringify(d)); renderRail();
  });
  function renderRail() {
    const vendor = S.servers.filter((s) => !s.builtIn), on = vendor.filter((s) => s.enabled);
    const missing = on.filter((s) => s.keys?.some((k) => !k.set));
    // badges only count things that need attention, like Shadow Manager's menu
    $('meta-roles').textContent = '';
    $('meta-mcp').textContent = missing.length || '';
    const a = S.ai;
    const aiBad = a.provider === 'claude' ? !a.claudeSignedIn : !!a.problem; // your own server may need no key
    $('meta-ai').textContent = aiBad ? '!' : '';
    // count only what the Keys page shows: keys for the MCP servers that are on, and your own (AI sign-in is on AI engine)
    const list = S.keys.filter((k) => k.group !== 'ai');
    const unset = list.filter((k) => !k.set).length;
    $('meta-keys').textContent = '';
    $('mcpMeta').innerHTML = `${on.length} of ${vendor.length} on${missing.length ? `<br>${missing.length} missing a key` : ''}`;
    $('keysMeta').innerHTML = `${list.length - unset} set<br>${unset} not set`;
    // setup checklist: each step goes green once it is set up properly (Roles and Team rules are optional)
    const r = (k) => (S.rules.find((x) => x.key === k) || {}).value || '';
    const aiKeySet = a.provider === 'claude' ? a.claudeSignedIn : !a.problem;
    const keysOk = aiKeySet && list.filter((k) => k.group === 'server').every((k) => k.set);
    const ok = {
      ai: !aiBad, keys: keysOk,
      guards: !!r('VIT_COMPANY_DOMAIN') && r('VIT_COMPANY_DOMAIN') !== 'yourcompany.com' && !!r('SENIOR_IT_EMAIL'),
      mcp: vendor.length > 0 && !missing.length,
      access: vendor.length > 0 && vendor.every((s) => Object.keys(s.access || {}).length > 0),
      chat: S.chat && (S.chat.slack.connected || S.chat.teams.connected || S.chat.webhooks.connected) ? true : null, roles: null, rules: null,
      signin: !!S.sso?.active,
      restart: !restartWhy.size,
    };
    // a step is ticked only when you mark it complete (Restart still ticks itself once nothing is waiting);
    // the automatic check just warns when a step marked complete still looks unfinished
    const marked = doneSteps();
    for (const [t, auto] of Object.entries(ok)) {
      const v = t === 'restart' ? auto : marked[t] ? true : auto === null ? null : false;
      const el = $('step-' + t); if (!el) continue;
      el.textContent = v ? '✓' : String([...document.querySelectorAll('nav.rail button .num')].findIndex((n) => n.id === 'step-' + t) + 1);
      el.className = 'num' + (v ? ' ok' : v === null ? ' opt' : '');
      el.parentElement.title = v ? 'Set up' : v === null ? 'Optional' : 'Not set up yet';
    }
    // the Setup tab: steps 1 to 9 in order, each with its state, a way to open it and to mark it complete
    const STEPS = [['ai', 'Pick the AI the agents use and sign it in.'], ['keys', 'Add the MCP servers you use and fill in their keys.'],
      ['guards', 'Company domain, senior IT and what agents may do on their own.'], ['mcp', 'Switch on the tools each server gives the team.'],
      ['access', 'Choose which agents use each server, and at what level.'], ['chat', 'Connect Slack, Teams or a webhook so people can ask for help.'],
      ['roles', 'Optional: adjust or add roles.'], ['rules', 'Optional: adjust the rules every agent follows.'], ['signin', 'Turn on sign-in so only your team can open Settings.']];
    $('setupList').innerHTML = STEPS.map(([t, what]) => `<li><span class="txt"><b>${esc(TITLES[t])}</b><span>${esc(what)}</span></span><button class="btn" data-open="${t}">Open</button></li>`).join('');
    if ($('meta-setup')) $('meta-setup').textContent = '';
    $('restartState').innerHTML = restartWhy.size ? tag('warn', 'Restart needed') : tag('ok', 'Up to date');
    $('restartNote').textContent = restartWhy.size ? `Waiting to apply: ${[...restartWhy].join('; ')}.` : (S.canRestart ? 'Nothing waiting. You can still restart if the team seems stuck.' : 'Restart it yourself here: stop and start npm run office and npm run listen.');
    $('restartBtn2').hidden = !S.canRestart;
    const busy = S.busy || [];
    $('teamStatus').textContent = busy.length ? `${busy.map(nice).join(', ')} working` : `${S.agents.length} agents, team idle`;
    $('teamStatus').classList.toggle('busy', busy.length > 0);
  }
  function renderRoles() {
    const cur = $('roleSel').value || S.agents[0]?.name;
    $('roleSel').innerHTML = S.agents.map((a) => `<option value="${esc(a.name)}"${a.name === cur ? ' selected' : ''}>${esc(nice(a.name))}</option>`).join('');
    $('agentList').innerHTML = S.agents.map((a) => `<button type="button" data-agent="${esc(a.name)}" aria-pressed="${a.name === cur}">${esc(a.title || nice(a.name))}${a.custom ? ' ' + tag('info', 'Custom') : ''}<span>${esc(a.description)}</span></button>`).join('');
    if (!$('newRoleModel').options.length) { $('newRoleModel').innerHTML = opts(S.models.filter((m) => m !== 'inherit'), 'sonnet'); $('newRoleEffort').innerHTML = opts(S.efforts, 'medium'); }
    const a = S.agents.find((x) => x.name === $('roleSel').value);
    if (!a) return;
    $('roleName').textContent = a.title || nice(a.name);
    $('roleRemove').hidden = !a.custom;
    $('roleModelTag').textContent = [a.model, a.effort].filter(Boolean).join(', ');
    $('roleDesc').value = a.description;
    $('roleModel').innerHTML = opts(S.models, a.model);
    $('roleEffort').innerHTML = opts(['', ...S.efforts], a.effort);
    $('roleBody').value = a.body;
    $('roleTools').textContent = a.tools || 'none';
    $('roleToolsSum').textContent = `Tools this agent can use (${a.tools ? a.tools.split(',').length : 0})`;
  }
  const toolCount = (s) => (Object.values(s.tools || {}).includes('*') ? 'all' : Object.values(s.tools || {}).reduce((n, x) => n + x, 0));
  // which of a server's tools the agents may use, and from which level up
  async function pickTools(name) {
    const box = $('toolPick');
    box.hidden = false; box.innerHTML = `<h3>${esc(name)}</h3><div class="body"><p class="note">Asking ${esc(name)} what it can do…</p></div>`;
    box.scrollIntoView({ block: 'nearest' });
    const r = await fetch('/api/settings/server-tools', { method: 'POST', headers: { 'content-type': 'application/json', 'x-vit-settings': '1' }, body: JSON.stringify({ name }) });
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (!r.ok || j.error) { box.innerHTML = `<h3>${esc(name)}<span class="grow"></span><button class="btn" data-toolclose>Close</button></h3><div class="body"><p class="note">${esc(j.error)}</p></div>`; return; }
    box.innerHTML = `<h3>Tools on ${esc(name)}<span class="grow"></span><button class="btn" data-toolclose>Close</button></h3>
      <div class="body"><p class="note">${j.suggested ? 'Tools that only read are suggested for Viewer. Nothing is given to the agents until you save. ' : ''}Viewer tools go to everyone with access, Editor tools to Editors and Leads, Lead tools to Leads only.</p></div>
      <div class="wrap"><table><thead><tr><th>Tool</th><th>Who gets it</th></tr></thead><tbody>${j.tools.map((t) => `<tr><td><b>${esc(t.name)}</b> ${t.reads ? tag('info', 'Reads') : tag('warn', 'May change things')}<div class="sub">${esc(t.description)}</div></td>
        <td><select class="port ${esc(t.level)}" data-tool="${esc(t.name)}" aria-label="Level for ${esc(t.name)}"><option value="none"${t.level === 'none' ? ' selected' : ''}>Nobody</option>${['viewer', 'editor', 'lead'].map((l) => `<option value="${l}"${l === t.level ? ' selected' : ''}>${LEVEL[l]}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div>
      <div class="body"><div class="actions"><span class="left">Then set each agent's level under Access.</span><button class="btn primary" id="toolSave" data-server="${esc(name)}">Save tools</button></div></div>`;
    box.scrollIntoView({ block: 'nearest' });
  }
  // Keys column: the keys a server needs, and for servers that sign in through the browser (Confluence, Notion...)
  // whether Claude Code is signed in to it, since those have no key here to show
  function keysCell(s) {
    const keys = (s.keys || []).map((k) => tag(k.set ? 'ok' : 'warn', `${k.key} ${k.set ? 'set' : 'not set'}`));
    if (isOauth(s)) {
      const st = mcpAuth?.servers?.[s.name];
      keys.push(!s.enabled ? '<span class="sub">Signs in through the browser</span>'
        : !S.claudeTrusted ? tag('warn', 'Needs this folder trusted first')
        : !mcpAuth ? '<span class="sub">Browser sign-in: checking…</span>'
        : st === 'connected' ? tag('ok', 'Signed in (browser)')
        : `${tag('warn', 'Needs sign-in')} <a href="#keys">Sign in</a>`);
      if (!mcpAuth && s.enabled) setTimeout(() => loadMcpAuth(), 0);
    }
    return keys.length ? keys.join('') : `<span class="sub">${s.builtIn || s.where?.startsWith('node ') ? 'No keys needed' : 'None'}</span>`;
  }
  // a warning (with the fix) when Claude Code doesn't trust this folder: it then ignores the team's own settings
  function trustNote() {
    if (S.claudeTrusted !== false) return '';
    return `<div class="panel" style="border-color:#F0B44C"><h3>Claude Code doesn't trust this folder yet</h3><div class="body"><p class="note">Until it does, Claude Code ignores this team's own settings here: the MCP servers you added (Confluence, Notion…) stay "awaiting approval" and can't sign in, and the agents' tool permissions aren't applied. Trusting it is the same as answering yes to Claude Code's "Do you trust the files in this folder?" question, for this folder only.</p><div class="actions"><span class="left"></span><button class="btn primary" data-claudetrust>Trust this folder</button></div></div></div>`;
  }
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-claudetrust]'); if (!b) return;
    if (!confirm('Let Claude Code trust this folder? It then applies this team\'s own settings here: the MCP servers you added and the agents\' tool permissions.')) return;
    b.disabled = true;
    try { await quiet('claude-trust'); S.claudeTrusted = true; mcpAuth = null; renderServers(); drawAdded(); loadMcpAuth(true); }
    catch (err) { b.disabled = false; alert(err.message); }
  });
  function renderServers() {
    if ($('toolsTrust')) $('toolsTrust').innerHTML = trustNote();
    const mine = S.servers.filter((s) => !s.builtIn);
    $('serverList').innerHTML = !mine.length ? '<tr><td colspan="4" class="sub">No MCP servers yet. Add your own below.</td></tr>' : mine.map((s) => `
      <tr><td><b>${esc(s.name)}</b> ${s.builtIn ? tag('info', 'Built in') : ''}
          <span class="where">${s.builtIn ? 'Part of the team. Always on.' : esc(s.vendor)}${s.where ? `, ${esc(s.where)}` : ''}${s.auth ? `, ${esc(/oauth/i.test(s.auth) ? 'signs in through the browser' : s.auth)}` : ''}</span></td>
        <td><div class="keys">${keysCell(s)}</div></td>
        <td>${s.builtIn ? tag('ok', 'On') : `<label class="switch"><input type="checkbox" data-toggle="${esc(s.name)}"${s.enabled ? ' checked' : ''} aria-label="${esc(s.name)} on"><i></i></label>`}</td>
        <td class="end">${s.builtIn ? '' : `<button class="btn" data-tools="${esc(s.name)}">${toolCount(s) ? `Tools (${toolCount(s)})` : 'Choose tools'}</button> `}${s.removable ? `<button class="btn danger" data-remove="${esc(s.name)}">Remove</button>` : ''}</td></tr>`).join('');
    const base = (S.devicePublicUrl || location.origin).replace(/\/+$/, '');
    $('devMac').value = `curl -fsSL ${base}/device/install.sh -o /tmp/vit-install.sh && bash /tmp/vit-install.sh TOKEN company.com`;
    $('devWin').value = `$t='TOKEN'; $d='company.com'; iex ((iwr -UseBasicParsing '${base}/device/install.ps1').Content)`;
    $('deviceApp').textContent = S.deviceMacApp ? '(signed Mac app ready)' : '(no signed Mac app yet: Macs run the plain script)';
    $('deviceList').innerHTML = !(S.devices || []).length ? '<tr><td colspan="3" class="sub">No devices yet. They show here a minute after the helper is installed.</td></tr>'
      : S.devices.map((d) => `<tr><td><b>${esc(d.name)}</b> ${tag('info', d.platform === 'mac' ? 'Mac' : 'Windows')}</td><td>${esc(d.user || '-')}</td><td>${d.last_seen ? esc(new Date(d.last_seen).toLocaleString()) : '-'}</td></tr>`).join('');
    $('deviceEnrol').textContent = S.deviceEnrolSet ? 'Enrolment token set' : 'No MDM enrolment token yet (VIT_DEVICE_ENROL_TOKEN under Keys)';
    const picked = new Set([...document.querySelectorAll('#addRoles input:checked')].map((x) => x.value));
    $('addRoles').innerHTML = S.roles.map((r) => `<label><input type="checkbox" value="${esc(r.id)}"${picked.has(r.id) ? ' checked' : ''}> ${esc(r.name)}</label>`).join('');
  }
  const LEVEL = { none: 'None', viewer: 'Viewer', editor: 'Editor', lead: 'Lead' };
  function renderAccess() {
    const servers = S.servers.filter((s) => !s.builtIn);
    if (!servers.length) { $('accessTable').innerHTML = '<tbody><tr><td class="sub" style="text-align:left">No MCP servers yet. Add one under Tools and it shows here, so you can give each agent None, Viewer, Editor or Lead.</td></tr></tbody>'; return; }
    const head = `<tr><th scope="col"><span class="sr">Agent</span></th>${servers.map((s) => `<th scope="col" class="${s.enabled ? '' : 'off'}">${esc(s.name)}</th>`).join('')}</tr>`;
    const rows = S.agents.map((a) => `<tr><th scope="row">${esc(nice(a.name))}</th>${servers.map((s) => {
      const lvl = s.access[a.name] || 'none';
      return `<td class="${s.enabled ? '' : 'gone'}"><select class="port ${esc(lvl)}" data-server="${esc(s.name)}" data-agent="${esc(a.name)}" aria-label="${esc(nice(a.name))} on ${esc(s.name)}">${S.levels.map((l) => `<option value="${esc(l)}"${l === lvl ? ' selected' : ''}>${esc(LEVEL[l] || l)}</option>`).join('')}</select></td>`;
    }).join('')}</tr>`).join('');
    $('accessTable').innerHTML = `<thead>${head}</thead><tbody>${rows}</tbody>`;
  }
  // ---- apps within a server, and role groups ----
  const openServers = new Set(['ms365']);
  const listing = new Set();
  const k = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
  const groupName = (id) => (S.toolApps.groups.find((g) => g.id === id) || {}).name || id;
  const chev = '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
  function serverInside(s, groups) {
    const head = `<div class="actions"><div class="left checks"><label><input type="checkbox" data-appmanaged="${esc(s.name)}"${s.managed ? ' checked' : ''}${s.known ? '' : ' disabled'}> Split into apps</label></div>
      <button class="btn" data-appcatalog="${esc(s.name)}"${listing.has(s.name) ? ' disabled' : ''}>${listing.has(s.name) ? 'Asking the server…' : s.known ? 'List tools again' : 'List its tools'}</button></div>`;
    if (!s.known) return head + `<p class="note">${listing.has(s.name) ? 'Asking the server what tools it has…' : 'Its tools haven\'t been listed yet. If it needs a key or a sign-in, add that first.'}</p>`;
    const cols = s.managed ? groups : [];
    const rows = s.apps.map((a) => `<tr><td><b>${esc(a.name)}</b>
        <details><summary>${a.tools.length} tool${a.tools.length === 1 ? '' : 's'}</summary><div class="toollist">${a.tools.map((t) => `<span title="${esc(t.description)}">${esc(t.name)}</span><span>${k(t.tokens)}</span>`).join('')}</div></details></td>
        <td class="size">${k(a.tokens)}</td>
        ${cols.map((g) => `<td><input type="checkbox" data-grant="${esc(g.id)}" data-app="${esc(a.id)}" data-server="${esc(s.name)}"${(s.grants[g.id] || []).includes(a.id) ? ' checked' : ''} aria-label="${esc(g.name)} may use ${esc(a.name)} on ${esc(s.vendor)}"></td>`).join('')}</tr>`).join('');
    const table = `<div class="wrap"><table class="apps"><thead><tr><th scope="col">App</th><th scope="col">Size</th>${cols.map((g) => `<th scope="col">${esc(g.name)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
    const who = s.perAgent.map((x) => tag(x.tokens > 50000 ? 'warn' : x.tokens > 15000 ? 'info' : 'ok', `${nice(x.agent)}: ${x.tools} tools, about ${k(x.tokens)} a step${s.managed && !x.governed ? ' (own tools)' : ''}`)).join('');
    return head + (s.managed && !groups.length ? '<p class="note">Add a role group below, then tick its apps here.</p>' : '') + table +
      `<p class="note">${s.managed ? 'Agents in a group with ticks here get only those apps. Agents marked "own tools" aren\'t in such a group and keep their usual tools.' : 'Not split: each agent has the tools from its role and its Access level. Split it to choose apps by group.'}</p>
      <div class="agentsizes">${who || '<span class="sub">No agent has tools on this server.</span>'}</div>`;
  }
  function renderToolApps() {
    const T = S.toolApps;
    if (!T || !T.servers.length) { $('appsBody').innerHTML = '<p class="note">No servers yet.</p>'; return; }
    $('appsBody').innerHTML = T.servers.map((s) => {
      const most = Math.max(0, ...s.perAgent.map((x) => x.tokens));
      const sum = s.known ? `${s.known} tools · ${s.apps.length} apps · about ${k(s.totalTokens)} tokens in all` : 'Tools not listed yet';
      return `<details class="srvfold" data-fold="${esc(s.name)}"${openServers.has(s.name) ? ' open' : ''}>
        <summary>${chev}<b>${esc(s.vendor)}</b><span class="sub">${esc(sum)}</span><span class="grow"></span>
          ${s.known && s.perAgent.length ? tag(most > 50000 ? 'warn' : 'info', `Most for one agent: ${k(most)}`) : ''}${s.managed ? tag('ok', 'Split into apps') : ''}${s.enabled ? '' : tag('', 'Off')}</summary>
        <div class="inside">${serverInside(s, T.groups)}</div></details>`;
    }).join('');
  }
  async function listTools(name, quiet) {
    if (listing.has(name)) return;
    listing.add(name); renderToolApps();
    if (quiet) {
      await fetch('/api/settings/tool-catalog', { method: 'POST', headers: { 'content-type': 'application/json', 'x-vit-settings': '1' }, body: JSON.stringify({ server: name }) }).catch(() => {});
      listing.delete(name); await load(false);
    } else { await post('tool-catalog', { server: name }); listing.delete(name); renderToolApps(); }
  }
  $('appsPanel').addEventListener('toggle', (e) => {
    const d = e.target.closest?.('details.srvfold'); if (!d || e.target !== d) return;
    if (d.open) openServers.add(d.dataset.fold); else openServers.delete(d.dataset.fold);
    const s = S.toolApps.servers.find((x) => x.name === d.dataset.fold);
    if (d.open && s && !s.known && s.enabled) listTools(s.name, true); // opening a server whose tools aren't known yet looks them up
  }, true);
  $('appsPanel').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b?.dataset.appcatalog) listTools(b.dataset.appcatalog, false);
  });
  $('appsPanel').addEventListener('change', (e) => {
    const c = e.target;
    if (c.dataset.appmanaged) post('tool-apps-managed', { server: c.dataset.appmanaged, on: c.checked });
    if (c.dataset.grant) post('tool-grant', { server: c.dataset.server, group: c.dataset.grant, app: c.dataset.app, on: c.checked });
  });
  function renderGroups() {
    const T = S.toolApps;
    const box = (id, chosen) => S.agents.map((a) => `<label><input type="checkbox" value="${esc(a.name)}" data-groupagent="${esc(id)}"${chosen.includes(a.name) ? ' checked' : ''}> ${esc(nice(a.name))}</label>`).join('');
    $('groupList').innerHTML = !T.groups.length ? '<p class="note">No role groups yet.</p>' : T.groups.map((g) => `<div class="groupcard">
        <div class="row"><input value="${esc(g.name)}" data-groupname="${esc(g.id)}" aria-label="Group name"><button class="btn primary" data-groupsave="${esc(g.id)}">Save</button><button class="btn danger" data-groupremove="${esc(g.id)}">Remove</button></div>
        <div class="checks" style="margin-top:8px">${box(g.id, g.agents)}</div></div>`).join('');
    const picked = new Set([...document.querySelectorAll('#newGroupAgents input:checked')].map((x) => x.value));
    $('newGroupAgents').innerHTML = S.agents.map((a) => `<label><input type="checkbox" value="${esc(a.name)}"${picked.has(a.name) ? ' checked' : ''}> ${esc(nice(a.name))}</label>`).join('');
  }
  $('groupList').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.groupsave) {
      const id = b.dataset.groupsave;
      const agents = [...document.querySelectorAll(`[data-groupagent="${CSS.escape(id)}"]:checked`)].map((x) => x.value);
      post('tool-group', { id, name: document.querySelector(`[data-groupname="${CSS.escape(id)}"]`).value, agents });
    }
    if (b.dataset.groupremove && confirmBox(`Remove the role group ${groupName(b.dataset.groupremove)}? Its agents lose the apps it gave them.`, b)) post('tool-group-remove', { id: b.dataset.groupremove });
  });
  $('newGroupAdd').addEventListener('click', async () => {
    const agents = [...document.querySelectorAll('#newGroupAgents input:checked')].map((x) => x.value);
    if (await post('tool-group', { name: $('newGroupName').value, agents })) { $('newGroupName').value = ''; document.querySelectorAll('#newGroupAgents input').forEach((x) => { x.checked = false; }); renderGroups(); }
  });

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
  // What each provider needs. The form changes with the provider: its key, its base address (only where one is
  // needed) and its models, fetched from the provider by the server so the key never reaches this page.
  const AI_INFO = {
    claude: { about: 'Runs through Claude Code. Each role\'s model (Haiku, Sonnet, Opus) is set under Roles.' },
    openrouter: { about: 'One OpenRouter key (openrouter.ai/keys), then any model that can use tools, from Anthropic, Google, Moonshot (Kimi), DeepSeek, OpenAI and more. Switching AI is a model change.', key: 'OpenRouter API key' },
    openai: { about: 'Direct to OpenAI with an OpenAI API key (a ChatGPT Plus subscription can\'t be used).', key: 'OpenAI API key' },
    gemini: { about: 'Direct to Google with a Gemini API key from Google AI Studio.', key: 'Gemini API key' },
    kimi: { about: 'Direct to Moonshot with a Kimi API key (OpenAI-compatible API).', key: 'Moonshot API key', base: 'Base address (optional: https://api.moonshot.cn/v1 for China accounts)' },
    deepseek: { about: 'Direct to DeepSeek with a DeepSeek API key (OpenAI-compatible API).', key: 'DeepSeek API key' },
    'azure-openai': { about: 'Your Azure OpenAI resource. The model is your deployment name.', key: 'Azure OpenAI key', base: 'Base address: https://<resource>.openai.azure.com/openai/v1' },
    'openai-compatible': { about: 'Your own server or gateway (Ollama, LM Studio, vLLM…) that speaks the OpenAI API.', key: 'API key (only if your server needs one)', base: 'Base address, for example http://localhost:11434/v1' },
  };
  const CLAUDE_MODES = {
    login: { key: '', help: 'Press Sign in with Claude: a browser window opens on this computer where you sign in, with your company\'s single sign-on if it uses one. Nothing to paste. On a server or in Docker, use a token instead.' },
    token: { key: 'Claude subscription token', help: 'In a terminal, run claude setup-token, sign in, and paste the token it prints (it starts sk-ant-oat). Uses your Pro or Max plan.' },
    api: { key: 'Anthropic API key', help: 'Create a key at console.anthropic.com > API keys (it starts sk-ant-api). Billed per use.' },
  };
  const aiForm = () => ({ claudeMode: $('aiClaudeMode').value, provider: $('aiProv').value, model: $('aiModel').value.trim(), modelFast: $('aiFast').value.trim(), baseUrl: $('aiBase').value.trim(), apiKey: $('aiKey').value.trim() });
  async function aiAsk(action) {
    const r = await fetch(`/api/settings/${action}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-vit-settings': '1' }, body: JSON.stringify(aiForm()) });
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }
  let modelsAsked = 0;
  async function loadAiModels() {
    const f = aiForm(), ask = ++modelsAsked;
    $('aiModelList').innerHTML = ''; $('aiCount').textContent = '';
    if (f.provider === 'claude' || (AI_INFO[f.provider].base && f.provider !== 'kimi' && !f.baseUrl)) return;
    $('aiCount').textContent = '(loading models…)';
    try {
      const { models } = await aiAsk('ai-models');
      if (ask !== modelsAsked) return; // the provider changed meanwhile
      $('aiModelList').innerHTML = models.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
      $('aiCount').textContent = models.length ? `(${models.length} to choose from: type to search)` : '';
    } catch (e) { if (ask === modelsAsked) $('aiCount').textContent = `(${e.message.replace(/\.$/, '')}: type the model name)`; }
  }
  // fill the provider-dependent fields: the saved values for the saved provider, empty ones for another
  function showAiProvider(id) {
    const a = S.ai, info = AI_INFO[id] || {}, saved = id === a.provider, claude = id === 'claude';
    const mode = $('aiClaudeMode').value, cm = CLAUDE_MODES[mode];
    $('aiAbout').textContent = claude ? `${info.about} ${cm.help}` : info.about || '';
    $('aiClaudeRow').hidden = !claude;
    $('aiModelRow').style.display = claude ? 'none' : ''; // .grid2 sets display, so hidden alone isn't enough
    $('aiKeyLabel').textContent = claude ? cm.key : info.key || 'API key';
    $('aiKeyRow').hidden = claude && mode === 'login';
    $('aiLoginRow').hidden = !(claude && mode === 'login');
    if (claude && mode === 'login') showSignIn();
    $('aiKey').value = '';
    const keySaved = claude ? (mode === 'api' ? a.claudeApiKeySet : a.claudeTokenSet) : saved && a.keySet;
    $('aiKey').placeholder = keySaved ? 'Saved. Leave empty to keep it.' : claude ? 'Paste it here' : 'Paste the key';
    $('aiBaseRow').hidden = claude || !info.base;
    $('aiBaseLabel').textContent = info.base || '';
    $('aiBase').value = saved ? a.baseUrl : '';
    $('aiModel').value = saved ? a.model : ''; $('aiFast').value = saved ? a.modelFast : '';
    $('aiTestOut').textContent = '';
    loadAiModels();
  }
  // Sign in with Claude: the office starts Claude's own sign-in on this computer and watches until it is done
  async function signInAsk(action, body = {}) {
    const r = await fetch(`/api/settings/${action}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-vit-settings': '1' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }
  function paintSignIn(s) {
    const text = !s.installed ? 'Claude Code isn\'t installed on this computer, so it can\'t sign in here. Install it, or use a token instead.'
      : s.loggedIn ? `Signed in to Claude${s.account ? ' as ' + s.account : ''}${s.org ? ' (' + s.org + ')' : ''}. The agents use this account.`
      : s.running ? (s.codeSent ? 'Checking the code…' : 'Press Open the sign-in page if no window opened, sign in (single sign-on works), then paste the code it shows below. This page updates by itself.')
      : s.error ? `The sign-in didn't finish: ${s.error}` : 'Not signed in yet.';
    $('aiLoginState').innerHTML = dot(!!s.loggedIn, esc(text), esc(text));
    $('aiSignIn').textContent = s.loggedIn ? 'Sign in again' : 'Sign in with Claude';
    $('aiSignIn').disabled = !!s.running || !s.installed;
    $('aiSignOut').hidden = !s.loggedIn;
    $('aiSignInLink').hidden = !(s.running && s.url); if (s.url) $('aiSignInLink').href = s.url;
    $('aiCodeRow').hidden = !(s.running && !s.loggedIn);
  }
  async function showSignIn() { try { paintSignIn(await signInAsk('claude-signin-status')); } catch (e) { $('aiLoginState').textContent = e.message; } }
  let signInTimer = null;
  function watchSignIn() {
    clearInterval(signInTimer);
    const until = Date.now() + 5 * 60e3;
    signInTimer = setInterval(async () => {
      let s; try { s = await signInAsk('claude-signin-status'); } catch { return; }
      paintSignIn(s);
      if (s.loggedIn) { clearInterval(signInTimer); S.ai.claudeSignedIn = true; renderRail(); }
      else if (!s.running || Date.now() > until) clearInterval(signInTimer);
    }, 2000);
  }
  function renderAi() {
    const a = S.ai;
    $('aiClaudeMode').value = a.claudeMode || 'token';
    $('aiProv').innerHTML = a.providers.map((p) => `<option value="${esc(p)}"${p === a.provider ? ' selected' : ''}>${esc(a.names?.[p] || nice(p))}</option>`).join('');
    showAiProvider(a.provider);
    $('aiStatus').innerHTML = a.provider === 'claude'
      ? dot(a.claudeSignedIn, a.claudeMode === 'login' ? 'Using the Claude account signed in on this computer' : 'Claude is signed in on the server', 'Not signed in yet: press Sign in with Claude below, or paste a Claude token or API key')
      : a.problem ? dot(false, '', esc(a.problem)) : dot(true, a.keySet ? 'Ready: the API key is set' : 'Ready: no API key needed', '');
  }
  // The Keys page starts empty: a panel appears for each MCP server you switch on or add (under Tools) and for keys
  // you add yourself. The AI's own sign-in is on the AI engine page.
  // where to find each built-in server key, shown under the key name
  const WHERE = {
    MS_TENANT_ID: 'Entra admin center (entra.microsoft.com) > Identity > Overview: Tenant ID',
    MS_CLIENT_ID: 'Entra admin center > App registrations > your app > Overview: Application (client) ID',
    MS_CLIENT_SECRET: 'Entra admin center > App registrations > your app > Certificates & secrets > New client secret: copy the Value (shown once)',
    ATLASSIAN_SITE: 'Your Jira address without https://, e.g. yourcompany.atlassian.net',
    ATLASSIAN_EMAIL: 'The email of the Atlassian account that made the API token',
    ATLASSIAN_API_TOKEN: 'id.atlassian.com > Security > API tokens > Create API token with scopes (app: Atlassian MCP, not Legacy)',
  };
  function renderKeys() {
    const row = (k) => `<tr><td><span class="k">${esc(k.key)}</span>${k.for ? `<div class="sub">${esc(k.for)}</div>` : ''}${k.help ? `<div class="sub" title="${esc(k.help)}">${esc(k.help.length > 140 ? k.help.slice(0, 137) + '…' : k.help)}</div>` : ''}</td><td>${k.set ? tag('ok', 'Set') : tag('warn', 'Not set')}</td>
      <td><input type="password" autocomplete="off" data-keyval="${esc(k.key)}" placeholder="Paste a new value" aria-label="New value for ${esc(k.key)}"></td>
      <td class="end"><button class="btn" data-key="${esc(k.key)}">Save key</button>${k.set ? ` <button class="btn" data-keyclear="${esc(k.key)}" title="Empty this value so you can paste it again">Clear</button>` : ''}${k.group === 'custom' ? ` <button class="btn danger" data-keyremove="${esc(k.key)}">Remove</button>` : ''}</td></tr>`;
    const table = (rows) => `<div class="wrap"><table class="keyTable"><thead><tr><th>Key</th><th>Status</th><th>Replace with</th><th><span class="sr">Save</span></th></tr></thead><tbody>${rows}</tbody></table></div>`;
    const server = S.keys.filter((k) => k.group === 'server'), mine = S.keys.filter((k) => k.group === 'custom');
    const panels = [...new Set(server.map((k) => k.for))].sort().map((srv) => {
      const keys = server.filter((k) => k.for === srv);
      return `<div class="panel"><h3>${esc(srv)} <span class="sub" style="font-weight:400">MCP server, ${keys.filter((k) => k.set).length} of ${keys.length} set</span>${keys.some((k) => k.set) ? ` <button class="btn danger" style="float:right" data-keyclearall="${esc(keys.filter((k) => k.set).map((k) => k.key).join(','))}" title="Empty every value for this server so you can enter them again">Clear all keys</button>` : ''}</h3>${table(keys.map((k) => row({ ...k, for: '', help: WHERE[k.key] || '' })).join(''))}</div>`;
    });
    if (mine.length) panels.push(`<div class="panel"><h3>Your keys <span class="sub" style="font-weight:400">${mine.filter((k) => k.set).length} of ${mine.length} set</span></h3>
      <div class="body"><p class="note">Keys added on their own in an earlier version. Used in an MCP server as \${KEY_NAME}.</p></div>${table(mine.map(row).join(''))}</div>`);
    // one-click servers: each adds itself (or switches on), then its key boxes appear below
    const qTile = (q) => `<div class="qtile" title="${esc(q.about)}"><div class="qlogo">${q.site ? `<img src="https://www.google.com/s2/favicons?domain=${encodeURIComponent(q.site)}&sz=64" alt="" width="40" height="40" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{textContent:'${esc(q.vendor).slice(0, 1)}'}))">` : `<span>${esc(q.vendor).slice(0, 1)}</span>`}</div><b>${esc(q.vendor)}</b><details><summary>About</summary><p class="note">${esc(q.about)}</p></details>${q.pending ? `<span class="pill warn" title="Paste these on this page: ${esc(q.needs.join(', '))}">Needs keys</span>` : ''}<div class="qbtns"><button class="btn primary" data-quick="${esc(q.id)}"${q.pending ? ` data-needs="${esc(q.needs[0] || '')}"` : ''}>${q.pending ? 'Finish setup' : 'Add'}</button>${q.pending ? `<button class="btn" data-quickremove="${esc(q.id)}" title="Not using it: undo the add">Remove</button>` : ''}</div></div>`;
    const qOrder = ['Identity and access', 'Email and workspace', 'Devices', 'Network', 'Security', 'Cloud', 'Monitoring and logs', 'Service desk', 'People and HR', 'IT assets', 'Documentation', 'Developer tools', 'Business apps', 'Other'];
    const qGroups = qOrder.map((g) => [g, (S.quick || []).filter((q) => (q.group || 'Other') === g).sort((a, b) => a.vendor.localeCompare(b.vendor))]).filter(([, l]) => l.length);
    $('keyQuick').innerHTML = (S.quick || []).length ? `<div class="panel"><h3>Quick add an MCP server</h3>${qGroups.map(([g, l]) => `<h4 class="qhead">${esc(g)}</h4><div class="qgrid">${l.map(qTile).join('')}</div>`).join('')}
      <div class="body"><p class="note">After adding one, paste its keys below, then choose its tools under Tools. Agents get no tools until you do.</p></div></div>` : '';
    drawAdded(); loadMcpAuth();
    $('keyGroups').innerHTML = panels.join('') || '<div class="panel"><div class="body"><p class="note">No keys yet. Quick add a server above, or add your own under Tools, and the keys it needs show up here. The AI\'s sign-in is on the AI engine page.</p></div></div>';
  }

  // ── MCP servers you added: each with its status, and Sign in for the ones that sign in through the browser.
  // Their sign-in is kept by Claude Code (the agents run in it), so the office asks Claude Code for the status.
  let mcpAuth = null, mcpAuthBusy = false;
  const quiet = async (action, body = {}) => {
    const r = await fetch(`/api/settings/${action}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-vit-settings': '1' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  };
  const isOauth = (s) => /oauth/i.test(s.auth || '') && /^https?:/.test(s.where || '');
  async function loadMcpAuth(force) {
    if (mcpAuthBusy || (mcpAuth && !force)) return;
    if (!(S.servers || []).some((s) => !s.builtIn && s.enabled && isOauth(s))) return;
    mcpAuthBusy = true;
    try { mcpAuth = await quiet('mcp-auth'); } catch (err) { mcpAuth = { servers: {}, error: err.message }; }
    mcpAuthBusy = false;
    drawAdded(); renderServers();
  }
  function drawAdded() {
    const el = $('keyAdded'); if (!el) return;
    const mine = (S.servers || []).filter((s) => !s.builtIn);
    if (!mine.length) { el.innerHTML = ''; return; }
    const status = (s) => {
      if (!s.enabled) return tag('', 'Switched off');
      const missing = (s.keys || []).filter((k) => !k.set).map((k) => k.key);
      if (missing.length) return tag('warn', 'Needs keys') + ` <span class="note">${esc(missing.join(', '))}</span>`;
      if (!isOauth(s)) return tag('ok', 'Ready');
      const st = mcpAuth?.servers?.[s.name];
      if (!mcpAuth) return '<span class="note">Checking sign-in…</span>';
      if (st === 'connected') return tag('ok', 'Signed in');
      if (st === 'needs-auth') return tag('warn', 'Needs sign-in');
      return tag('warn', st ? `Not connected (${esc(st)})` : 'Unknown') + (mcpAuth.error ? ` <span class="note">${esc(mcpAuth.error)}</span>` : '');
    };
    const act = (s) => (s.enabled && isOauth(s) ? `<button class="btn${mcpAuth?.servers?.[s.name] === 'connected' ? '' : ' primary'}" data-mcpsignin="${esc(s.name)}">${mcpAuth?.servers?.[s.name] === 'connected' ? 'Sign in again' : 'Sign in'}</button>` : '');
    el.innerHTML = trustNote() + `<div class="panel"><h3>MCP servers you added<span class="grow"></span><button class="btn" id="mcpAuthRefresh">Check again</button></h3>
      <div class="wrap"><table><thead><tr><th>Server</th><th>Status</th><th><span class="sr">Sign in</span></th></tr></thead><tbody>${mine.map((s) => `<tr><td><b>${esc(s.vendor)}</b><div class="note">${esc(s.name)}</div></td><td>${status(s)}</td><td>${act(s)}</td></tr>
        <tr id="mcpsi-${esc(s.name)}" hidden><td colspan="3"><div class="note" data-mcpsimsg></div><div style="display:flex;gap:8px;margin-top:6px"><input type="text" placeholder="If the browser ends on a page that can't be reached, paste that page's address here" data-mcpsipaste style="flex:1"><button class="btn" data-mcpsisend="${esc(s.name)}">Send</button></div></td></tr>`).join('')}</tbody></table></div>
      <div class="body"><p class="note">Servers that sign in through the browser (Confluence, Notion, Google…) keep that sign-in in Claude Code on this computer, where the agents run. After signing in, pick each server's tools under Tools.</p></div></div>`;
  }
  async function mcpSignInFlow(name) {
    const row = $(`mcpsi-${name}`); row.hidden = false;
    const msg = row.querySelector('[data-mcpsimsg]');
    const show = (st) => { msg.innerHTML = `${esc(st.detail || '')}${st.url ? ` <a href="${esc(st.url)}" target="_blank" rel="noopener">Open the sign-in page</a>` : ''}`; };
    try {
      let st = await quiet('mcp-signin', { name }); show(st);
      const t0 = Date.now();
      while (!['done', 'failed', 'idle'].includes(st.state) && Date.now() - t0 < 10 * 60e3) {
        await new Promise((r) => setTimeout(r, 2000));
        st = await quiet('mcp-signin-status', { name }); show(st);
      }
      if (st.state === 'done') { toast(`${name}: signed in.`); row.hidden = true; await loadMcpAuth(true); }
      else if (st.state === 'failed') toast(`${name}: ${st.detail}`, true);
    } catch (err) { msg.textContent = err.message; }
  }
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-mcpsignin]'); if (b) { b.disabled = true; await mcpSignInFlow(b.dataset.mcpsignin); b.disabled = false; return; }
    const snd = e.target.closest('[data-mcpsisend]');
    if (snd) { const row = snd.closest('tr'); const input = row.querySelector('[data-mcpsipaste]'); try { await quiet('mcp-signin-paste', { name: snd.dataset.mcpsisend, address: input.value }); input.value = ''; } catch (err) { toast(err.message, true); } return; }
    if (e.target.id === 'mcpAuthRefresh') { mcpAuth = null; drawAdded(); loadMcpAuth(true); }
  });

  // ── Sign-in: provider cards (like an identity provider page), one editor at a time, and groups → roles
  const ROLE_NAME = { 'senior-it': 'Senior IT: office and Settings', it: 'IT: the office', user: 'User: Ask IT portal', none: 'No access' };
  // provider logos (Google, GitHub, Okta, Auth0, OpenID: Simple Icons, CC0; Microsoft four squares; JumpCloud and Local drawn here)
  const LOGO = {
    "google": "<svg viewBox=\"0 0 24 24\" width=\"26\" height=\"26\" aria-hidden=\"true\"><path fill=\"#4285F4\" d=\"M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z\"/></svg>",
    "github": "<svg viewBox=\"0 0 24 24\" width=\"26\" height=\"26\" aria-hidden=\"true\"><path fill=\"#ffffff\" d=\"M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12\"/></svg>",
    "okta": "<svg viewBox=\"0 0 24 24\" width=\"26\" height=\"26\" aria-hidden=\"true\"><path fill=\"#2f8fd8\" d=\"M12 0C5.389 0 0 5.35 0 12s5.35 12 12 12 12-5.35 12-12S18.611 0 12 0zm0 18c-3.325 0-6-2.675-6-6s2.675-6 6-6 6 2.675 6 6-2.675 6-6 6z\"/></svg>",
    "auth0": "<svg viewBox=\"0 0 24 24\" width=\"26\" height=\"26\" aria-hidden=\"true\"><path fill=\"#EB5424\" d=\"M21.98 7.448L19.62 0H4.347L2.02 7.448c-1.352 4.312.03 9.206 3.815 12.015L12.007 24l6.157-4.552c3.755-2.81 5.182-7.688 3.815-12.015l-6.16 4.58 2.343 7.45-6.157-4.597-6.158 4.58 2.358-7.433-6.188-4.55 7.63-.045L12.008 0l2.356 7.404 7.615.044z\"/></svg>",
    "jumpcloud": "<svg viewBox=\"0 0 24 24\" width=\"26\" height=\"26\" aria-hidden=\"true\"><path fill=\"#2fc5b0\" d=\"M18.5 10.2A6.5 6.5 0 0 0 6.1 8.4 5 5 0 0 0 6.5 18.4h11.8a4.1 4.1 0 0 0 .2-8.2z\"/></svg>",
    "entra": "<svg viewBox=\"0 0 24 24\" width=\"26\" height=\"26\" aria-hidden=\"true\"><path fill=\"#F25022\" d=\"M2 2h9.5v9.5H2z\"/><path fill=\"#7FBA00\" d=\"M12.5 2H22v9.5h-9.5z\"/><path fill=\"#00A4EF\" d=\"M2 12.5h9.5V22H2z\"/><path fill=\"#FFB900\" d=\"M12.5 12.5H22V22h-9.5z\"/></svg>",
    "oidc": "<svg viewBox=\"0 0 24 24\" width=\"26\" height=\"26\" aria-hidden=\"true\"><path fill=\"#F78C40\" d=\"M14.54.889l-3.63 1.773v18.17c-4.15-.52-7.27-2.78-7.27-5.5 0-2.58 2.8-4.75 6.63-5.41v-2.31C4.42 8.322 0 11.502 0 15.332c0 3.96 4.74 7.24 10.91 7.78l3.63-1.71V.888m.64 6.724v2.31c1.43.25 2.71.7 3.76 1.31l-1.97 1.11 7.03 1.53-.5-5.21-1.87 1.06c-1.74-1.06-3.96-1.81-6.45-2.11z\"/></svg>",
    "local": "<svg viewBox=\"0 0 24 24\" width=\"26\" height=\"26\" aria-hidden=\"true\"><g fill=\"none\" stroke=\"#9fb0ff\" stroke-width=\"1.8\" stroke-linecap=\"round\"><circle cx=\"12\" cy=\"8\" r=\"4\"/><path d=\"M4 21c1-4.5 4.2-7 8-7s7 2.5 8 7\"/></g></svg>"
    };
  let ssoOpen = null, roleRows = null;
  function renderSso() {
    const o = S.sso; if (!o) return;
    renderAccounts();
    $('ssoOn').value = String(o.on); $('ssoLocal').value = String(o.local.enabled);
    $('ssoUrl').value = o.publicUrl; $('ssoHours').value = o.sessionHours;
    $('ssoStatus').innerHTML = o.override ? dot(o.active, `On: VIT_OFFICE_LOGIN=${esc(o.override)} in .env`, `Off: VIT_OFFICE_LOGIN=${esc(o.override)} in .env`) : dot(o.active, 'On: the office asks everyone to sign in', 'Off');
    const on = o.providers.filter((p) => p.enabled);
    $('ssoMeta').innerHTML = `${on.length} provider${on.length === 1 ? '' : 's'} on<br>${o.local.accounts.length} Local account${o.local.accounts.length === 1 ? '' : 's'}`;
    $('meta-signin').textContent = '';
    const card = (id, name, ok, enabled) => `<div class="sso-card${ssoOpen === id ? ' sel' : ''}"><span class="ico">${LOGO[id] || ''}</span><b>${esc(name)}</b>
      ${ok ? tag(enabled ? 'ok' : 'info', enabled ? 'On' : 'Configured, off') : tag('warn', 'Not configured')}
      <button class="btn" data-sso="${esc(id)}">${ok ? 'Modify' : 'Configure'}</button></div>`;
    $('ssoCards').innerHTML = o.providers.map((p) => card(p.id, p.name, p.configured, p.enabled)).join('') + card('local', 'Local', o.local.accounts.length > 0, o.local.enabled);
    renderSsoEdit();
    if (!roleRows) roleRows = o.roleMap.map((r) => ({ ...r }));
    $('ssoRoleRows').innerHTML = roleRows.length ? roleRows.map((r, i) => `<tr><td><input data-rg="${i}" value="${esc(r.group)}" placeholder="it-senior" aria-label="Group"></td>
      <td><select data-rr="${i}" aria-label="Role">${o.roles.map((x) => `<option value="${esc(x)}"${x === r.role ? ' selected' : ''}>${esc(ROLE_NAME[x])}</option>`).join('')}</select></td>
      <td class="end"><button class="btn danger" data-rdel="${i}">Remove</button></td></tr>`).join('') : '<tr><td colspan="3" class="sub">No groups yet.</td></tr>';
    $('ssoDefault').innerHTML = ['user', 'it', 'senior-it', 'none'].map((x) => `<option value="${esc(x)}"${x === o.defaultRole ? ' selected' : ''}>${esc(ROLE_NAME[x])}</option>`).join('');
  }
  function renderAccounts() {
    const box = $('accountsBox'), o = S.sso; if (!box || !o) return;
    box.innerHTML = `<h3>Local accounts</h3><div class="body">
        <p class="note">User names and passwords kept by the office itself (only a scrypt hash is saved). Keep one senior IT account here as a way back in.</p>
        ${o.local.accounts.length ? `<div class="wrap"><table><thead><tr><th>User</th><th>Role</th><th><span class="sr">Remove</span></th></tr></thead><tbody>${o.local.accounts.map((a) => `<tr><td>${esc(a.user)}</td><td>${esc(ROLE_NAME[a.role] || a.role)}</td><td class="end"><button class="btn" data-localpw="${esc(a.user)}" data-role="${esc(a.role)}">Change password</button> <button class="btn danger" data-localdel="${esc(a.user)}">Remove</button></td></tr><tr data-pwrow="${esc(a.user)}" hidden><td colspan="3"><div class="actions"><input type="password" autocomplete="new-password" data-newpw="${esc(a.user)}" placeholder="New password for ${esc(a.user)} (12 characters or more)" aria-label="New password for ${esc(a.user)}" style="flex:1" /><button class="btn primary" data-pwsave="${esc(a.user)}" data-role="${esc(a.role)}">Save password</button></div></td></tr>`).join('')}</tbody></table></div>` : '<p class="note">No Local accounts yet.</p>'}
        <div class="grid2"><div><label class="f" for="locUser">User name</label><input id="locUser" autocomplete="off" /></div>
        <div><label class="f" for="locRole">Role</label><select id="locRole">${o.roles.map((x) => `<option value="${esc(x)}">${esc(ROLE_NAME[x])}</option>`).join('')}</select></div></div>
        <label class="f" for="locPw">Password (12 characters or more)</label><input id="locPw" type="password" autocomplete="new-password" />
        <div class="actions"><button class="btn primary" id="locAdd">Save account</button></div></div>`;
  }
  function renderSsoEdit() {
    const box = $('ssoEdit'), o = S.sso;
    box.hidden = !ssoOpen;
    if (!ssoOpen) return;
    const base = (o.publicUrl || location.origin).replace(/\/+$/, '');
    const p = o.providers.find((x) => x.id === ssoOpen);
    box.innerHTML = `<h3>${esc(p.name)}<span class="grow"></span><button class="btn" data-ssoclose>Close</button></h3><div class="body">
      <p class="note">${esc(p.help)}</p>
      <label class="f">Redirect (callback) address to give the provider</label><p class="callback">${esc(base + p.callback)}</p>
      ${p.fields.map((f) => `<label class="f" for="ssof-${esc(f.key)}">${esc(f.label)}</label><input id="ssof-${esc(f.key)}" data-ssofield="${esc(f.key)}" value="${esc(f.value)}" autocomplete="off" spellcheck="false" />`).join('')}
      <label class="f" for="ssoSecret">Client secret ${p.secretSet ? tag('ok', 'Set') : tag('warn', 'Not set')} Saved in .env as ${esc(p.secretKey)}, never shown again.</label>
      <input id="ssoSecret" type="password" autocomplete="off" placeholder="${p.secretSet ? 'Leave empty to keep it' : 'Paste the client secret'}" />
      <div class="actions"><div class="left checks"><label><input type="checkbox" id="ssoEnabled"${p.enabled ? ' checked' : ''}> Switched on (shows on the sign-in page)</label></div><button class="btn primary" id="ssoProvSave">Save ${esc(p.name)}</button></div></div>`;
  }

  // Chat: Slack, Teams and webhooks
  const CHAT_LOGO = {
    slack: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><g stroke-width="2.6" stroke-linecap="round"><path stroke="#36C5F0" d="M9 3v8"/><path stroke="#2EB67D" d="M21 9h-8"/><path stroke="#ECB22E" d="M15 21v-8"/><path stroke="#E01E5A" d="M3 15h8"/></g></svg>',
    teams: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="3" y="5" width="13" height="14" rx="2" fill="#5B5FC7"/><path d="M6.5 9h6M9.5 9v7" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/><circle cx="19" cy="8" r="2.2" fill="#7B83EB"/><rect x="16.5" y="11" width="5" height="7" rx="2" fill="#7B83EB"/></svg>',
    hook: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="#9fb0ff" stroke-width="1.8" stroke-linecap="round"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
  };
  function renderChat() {
    const c = S.chat; if (!c) return;
    $('icoSlack').innerHTML = CHAT_LOGO.slack; $('icoTeams').innerHTML = CHAT_LOGO.teams; $('icoHook').innerHTML = CHAT_LOGO.hook;
    const st = (ok) => ok ? tag('ok', 'Connected') : tag('warn', 'Not set up');
    $('slackState').innerHTML = st(c.slack.connected); $('teamsState').innerHTML = st(c.teams.connected); $('hookState').innerHTML = st(c.webhooks.connected);
    const set = (ok) => ok ? tag('ok', 'Set') : tag('warn', 'Not set');
    $('slackBotSet').innerHTML = set(c.slack.bot); $('slackAppSet').innerHTML = set(c.slack.app); $('teamsHookSet').innerHTML = set(c.teams.webhook);
    if (document.activeElement?.id !== 'slackChannels') $('slackChannels').value = c.slack.channels;
    $('teamsRead').checked = c.teams.readReplies;
    $('hookUrl').textContent = `${(S.sso?.publicUrl || location.origin).replace(/\/+$/, '').replace(/:4317$/, ':4318')}/webhook/inbound`;
    if (!$('hookSecretOut').dataset.shown) $('hookSecretOut').innerHTML = c.webhooks.secret ? 'Secret ' + tag('ok', 'Set') : 'Secret ' + tag('warn', 'Not set');
    $('hookOut').placeholder = c.webhooks.outgoing ? `${c.webhooks.outgoing} address(es) saved. Type to replace them.` : 'https://hooks.slack.com/…, https://…';
    if (document.activeElement?.id !== 'chatStaff') $('chatStaff').value = c.staff;
  }

  const APP_STATUS = { proposed: ['warn', 'Waiting for senior IT'], approved: ['info', 'Approved, being set up'], testing: ['info', 'Owner is testing'], released: ['ok', 'Live'], rejected: ['bad', 'Rejected'] };
  const when = (d) => new Date(d).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const people = (list) => !list.length ? '<span class="sub">Nobody yet</span>' : list.map((g) => `<div>${esc(g.person)} <span class="sub">approved by ${esc(g.approved_by)}, ${esc(when(g.at))}, ${esc(g.ticket)}</span></div>`).join('');
  async function loadApps() {
    const r = await fetch('/api/settings/apps', { cache: 'no-store' }).catch(() => null);
    const j = r && await r.json().catch(() => null);
    if (!r?.ok || !j) { $('appList').innerHTML = '<p class="note">Could not load the apps. Reload the page to try again.</p>'; return; }
    const todo = (a) => a.needs_you.length + (a.owner_status !== 'active' ? 1 : 0);
    $('meta-apps').textContent = j.apps.reduce((n, a) => n + todo(a), 0) || '';
    $('appList').innerHTML = !j.apps.length ? '<div class="panel"><div class="body"><p class="note">No apps yet. When someone asks for an app you don\'t have, the Access Manager proposes it here with an owner.</p></div></div>' : j.apps.map((a) => `
      <div class="panel${todo(a) ? ' accent' : ''}"><h3>${esc(a.name)}<span class="grow"></span>${tag(...(APP_STATUS[a.status] || ['', a.status]))}</h3><div class="body">
        <p class="note">${esc(a.description)}</p>
        ${a.needs_you.map((c) => `<p><b>Needs your decision:</b> ${esc(c.summary)}. In the chat, as senior IT, write <b>approve ${esc(c.id)}</b> or <b>reject ${esc(c.id)} because …</b></p>`).join('')}
        ${a.owner_status !== 'active' ? `<p><b>Needs a new owner:</b> ${esc(a.owner_name)} is ${a.owner_status === 'not in HR' ? 'not in HR' : `marked "${esc(a.owner_status)}" in HR`}. Ask the Access Manager to change the owner.</p>` : ''}
      </div><div class="wrap"><table class="srv"><tbody>
        <tr><td>Owner</td><td>${esc(a.owner_name)} <span class="sub">${esc(a.owner)}${a.owner_in_idp ? `, ${esc(a.owner_in_idp)}` : ''}</span></td></tr>
        ${a.group ? `<tr><td>Group</td><td>${esc(a.group)}</td></tr>` : ''}
        <tr><td>Has access</td><td>${people(a.access)}</td></tr>
        ${a.waiting.length ? `<tr><td>Waiting for it</td><td>${a.waiting.map(esc).join(', ')}</td></tr>` : ''}
        <tr><td>History</td><td>${a.history.map((h) => `<div><span class="sub">${esc(when(h.at))}</span> ${esc(/@|\s/.test(h.by) ? h.by : nice(h.by))}: ${esc(h.what)}${h.ref ? ` <span class="sub">${esc(h.ref)}</span>` : ''}</div>`).join('')}</td></tr>
      </tbody></table></div></div>`).join('');
    $('appListed').innerHTML = j.listed.map((x) => `<tr><td><b>${esc(x.name)}</b><span class="where">${esc(x.description)}</span></td><td>${x.approver === 'manager' ? "The person's manager" : esc(x.approver)}</td><td>${people(x.access)}</td></tr>`).join('') || '<tr><td colspan="3" class="sub">Nothing listed.</td></tr>';
  }

  async function load(first = true) {
    const r = await fetch('/api/settings', { cache: 'no-store' });
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (!r.ok || j.error) { $('loadMsg').textContent = j.error || `Could not load settings (HTTP ${r.status}).`; return; }
    S = j;
    for (const why of S.restartWhy || []) restartWhy.add(why);
    $('loadMsg').hidden = true;
    renderReport();
    renderRoles(); renderServers(); renderAccess(); renderToolApps(); renderGroups(); renderRules(); renderAi(); renderSso(); renderChat(); renderKeys(); renderRail(); showRestart(); loadApps();
    // the address names a section (#keys); the browser would jump to it, under the top bar
    if (first) { $('rulesText').value = S.teamRules; requestAnimationFrame(() => setTimeout(() => window.scrollTo(0, 0), 30)); }
  }

  // tabs, remembered in the address (#mcp, #keys…)
  const tabs = [...document.querySelectorAll('nav.rail button')];
  function show(id) {
    if (!tabs.some((b) => b.dataset.tab === id)) id = 'ai';
    for (const b of tabs) { b.classList.toggle('on', b.dataset.tab === id); b.setAttribute('aria-selected', String(b.dataset.tab === id)); }
    for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== id;
    $('pageTitle').textContent = TITLES[id] || 'Settings';
    if (id === 'apps' && S) loadApps(); // always the latest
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
  document.querySelectorAll('button[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    const box = $(b.dataset.copy);
    // the clipboard only works over https; on the local address the old way does
    try { await navigator.clipboard.writeText(box.value); } catch { box.select(); if (!document.execCommand('copy')) return toast('Select the text and copy it yourself', true); }
    toast('Copied');
  }));
  document.querySelectorAll('button[data-devcode]').forEach((b) => b.addEventListener('click', async () => {
    const r = await post('device-code', { user: $('devUser').value });
    if (!r?.code) return;
    const base = (S.devicePublicUrl || location.origin).replace(/\/+$/, ''), mac = b.dataset.devcode === 'mac';
    $('devOnceHow').textContent = mac ? 'Paste this in Terminal on that Mac and press Enter:' : 'Paste this in PowerShell (Run as administrator) on that PC and press Enter:';
    $('devOnceCmd').value = mac ? `curl -fsSL ${base}/device/install.sh -o /tmp/vit-install.sh && sudo bash /tmp/vit-install.sh ${r.code}`
      : `$t='${r.code}'; $d=''; iex ((iwr -UseBasicParsing '${base}/device/install.ps1').Content)`;
    $('devOnce').hidden = false;
  }));
  $('roleSave').addEventListener('click', () => post('agent', { name: $('roleSel').value, description: $('roleDesc').value, model: $('roleModel').value, effort: $('roleEffort').value || undefined, body: $('roleBody').value }));
  $('addRole').addEventListener('click', async () => {
    const j = await post('role-add', { name: $('newRoleName').value, title: $('newRoleTitle').value, description: $('newRoleDesc').value, model: $('newRoleModel').value, effort: $('newRoleEffort').value, body: $('newRoleBody').value });
    if (j) { const n = $('newRoleName').value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); for (const id of ['newRoleName', 'newRoleTitle', 'newRoleDesc', 'newRoleBody']) $(id).value = ''; $('roleSel').value = n; renderRoles(); }
  });
  $('roleRemove').addEventListener('click', (e) => { if (confirmBox(`Remove the ${$('roleSel').value} role?`, e.target)) post('role-remove', { name: $('roleSel').value }); });
  $('rulesSave').addEventListener('click', () => post('rules', { text: $('rulesText').value }));
  $('serverList').addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.tools) pickTools(t.dataset.tools);
    if (t.dataset.remove && confirmBox(`Remove ${t.dataset.remove}?`, t)) post('server-remove', { name: t.dataset.remove });
  });
  $('toolPick').addEventListener('change', (e) => { if (e.target.dataset.tool) e.target.className = 'port ' + e.target.value; });
  $('toolPick').addEventListener('click', async (e) => {
    if (e.target.closest('[data-toolclose]')) { $('toolPick').hidden = true; return; }
    if (e.target.id !== 'toolSave') return;
    const tools = Object.fromEntries([...document.querySelectorAll('#toolPick select[data-tool]')].map((x) => [x.dataset.tool, x.value]));
    if (await post('server-tools-save', { name: e.target.dataset.server, tools })) $('toolPick').hidden = true;
  });
  // a second click confirms (the page can't use confirm())
  function confirmBox(msg, btn) {
    if (btn.dataset.armed) return true;
    btn.dataset.armed = '1'; const old = btn.textContent; btn.textContent = 'Click again to confirm';
    setTimeout(() => { delete btn.dataset.armed; btn.textContent = old; }, 4000);
    toast(msg + ' Click again to confirm.');
    return false;
  }
  $('addServer').addEventListener('click', async () => {
    const where = $('addWhere').value.trim();
    const roles = [...document.querySelectorAll('#addRoles input:checked')].map((x) => x.value);
    const keys = $('addKeyName').value.split(/[\s,]+/).filter(Boolean).map((key) => ({ key }));
    const j = await post('server-add', { name: $('addName').value, vendor: $('addVendor').value, roles, oauth: $('addOauth').checked,
      ...(/^https?:\/\//.test(where) ? { url: where } : { command: where }), keys });
    if (j) { for (const id of ['addName', 'addVendor', 'addWhere', 'addKeyName']) $(id).value = ''; if (j.name) pickTools(j.name); }
  });
  $('accessTable').addEventListener('change', (e) => {
    const s = e.target.closest('select'); if (s) s.className = 'port ' + s.value; if (s) post('access', { server: s.dataset.server, agent: s.dataset.agent, level: s.value });
  });
  $('ruleList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-rule]'); if (b) post('rule', { key: b.dataset.rule, value: $('rule-' + b.dataset.rule).value });
  });
  $('aiProv').addEventListener('change', () => showAiProvider($('aiProv').value));
  $('aiKey').addEventListener('change', loadAiModels);
  $('aiClaudeMode').addEventListener('change', () => showAiProvider($('aiProv').value));
  $('aiSignOut').addEventListener('click', async () => {
    if (!confirm('Sign this computer out of its Claude account? The agents stop working until someone signs in again or a token is added.')) return;
    try { const s = await signInAsk('claude-signout'); paintSignIn(s); S.ai.claudeSignedIn = false; renderRail(); }
    catch (e) { $('aiLoginState').textContent = e.message; }
  });
  $('aiCodeSend').addEventListener('click', async () => {
    try { paintSignIn(await signInAsk('claude-signin-code', { code: $('aiCode').value.trim() })); $('aiCode').value = ''; watchSignIn(); }
    catch (e) { $('aiLoginState').textContent = e.message; }
  });
  $('aiSignIn').addEventListener('click', async () => {
    try { paintSignIn(await signInAsk('claude-signin', { sso: false, email: $('aiEmail').value.trim() })); watchSignIn(); }
    catch (e) { $('aiLoginState').textContent = e.message; }
  });
  $('aiBase').addEventListener('change', loadAiModels);
  $('aiTest').addEventListener('click', async () => {
    const b = $('aiTest'); b.disabled = true; $('aiTestOut').textContent = 'Testing…';
    try { const r = await aiAsk('ai-test'); $('aiTestOut').innerHTML = dot(r.ok, esc(r.detail), esc(r.detail)); }
    catch (e) { $('aiTestOut').innerHTML = dot(false, '', esc(e.message)); }
    b.disabled = false;
  });
  $('aiSave').addEventListener('click', () => post('ai', aiForm()));
  $('keyQuick').addEventListener('click', async (e) => {
    const rm = e.target.closest('button[data-quickremove]');
    if (rm) { rm.disabled = true; if (!(await post('server-quick-remove', { id: rm.dataset.quickremove }))) rm.disabled = false; return; }
    const b = e.target.closest('button[data-quick]'); if (!b) return;
    if (b.dataset.needs) { // already added: jump to the first key it still needs
      const input = document.querySelector(`input[data-keyval="${CSS.escape(b.dataset.needs)}"]`);
      if (input) { input.scrollIntoView({ behavior: 'smooth', block: 'center' }); input.focus(); return; }
    }
    b.disabled = true;
    if (!(await post('server-quick', { id: b.dataset.quick }))) b.disabled = false;
  });
  $('keyGroups').addEventListener('click', async (e) => {
    const rm = e.target.closest('button[data-keyremove]');
    if (rm) { if (confirmBox(`Remove ${rm.dataset.keyremove} and its value?`, rm)) post('key-remove', { key: rm.dataset.keyremove }); return; }
    const cl = e.target.closest('button[data-keyclear], button[data-keyclearall]');
    if (cl) {
      const keys = (cl.dataset.keyclear || cl.dataset.keyclearall).split(',').filter(Boolean);
      if (!confirmBox(`Clear ${keys.join(', ')}? You can paste new values afterwards.`, cl)) return;
      cl.disabled = true;
      let ok = 0; for (const key of keys) if (await post('key', { key, value: '' })) ok++;
      cl.disabled = false;
      if (ok) { restartWhy.add(`${keys.join(', ')} cleared`); showRestart(); }
      return;
    }
    const b = e.target.closest('button[data-key]'); if (!b) return;
    const input = document.querySelector(`input[data-keyval="${CSS.escape(b.dataset.key)}"]`);
    const clearable = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'].includes(b.dataset.key);
    if (!input.value && !clearable) { toast('Paste the new value first.', true); return; }
    if (!input.value && !confirmBox(`Clear ${b.dataset.key}?`, b)) return;
    const j = await post('key', { key: b.dataset.key, value: input.value });
    input.value = '';
    if (j) { restartWhy.add(`${b.dataset.key} replaced`); showRestart(); }
  });
  $('ssoCards').addEventListener('click', (e) => { const b = e.target.closest('button[data-sso]'); if (!b) return; if (b.dataset.sso === 'local') { location.hash = 'accounts'; return; } ssoOpen = b.dataset.sso; renderSso(); $('ssoEdit').scrollIntoView({ block: 'nearest' }); });
  $('accountsBox').addEventListener('click', async (e) => {
    const pw = e.target.closest('button[data-localpw]');
    if (pw) { const row = document.querySelector(`[data-pwrow="${CSS.escape(pw.dataset.localpw)}"]`); row.hidden = !row.hidden; if (!row.hidden) row.querySelector('input').focus(); return; }
    const pws = e.target.closest('button[data-pwsave]');
    if (pws) { const inp = document.querySelector(`[data-newpw="${CSS.escape(pws.dataset.pwsave)}"]`); await post('sso-local-add', { user: pws.dataset.pwsave, role: pws.dataset.role, password: inp.value }); inp.value = ''; return; }
    const del = e.target.closest('button[data-localdel]');
    if (del) { if (confirmBox(`Remove ${del.dataset.localdel}?`, del)) post('sso-local-remove', { user: del.dataset.localdel }); return; }
    if (e.target.id === 'locAdd') { const j = await post('sso-local-add', { user: $('locUser').value, role: $('locRole').value, password: $('locPw').value }); $('locPw').value = ''; if (j) $('locUser').value = ''; return; }
  });
  $('ssoEdit').addEventListener('click', async (e) => {
    if (e.target.closest('[data-ssoclose]')) { ssoOpen = null; renderSso(); return; }
    if (e.target.id === 'ssoProvSave') {
      const body = { id: ssoOpen, enabled: $('ssoEnabled').checked, secret: $('ssoSecret').value };
      for (const i of document.querySelectorAll('#ssoEdit [data-ssofield]')) body[i.dataset.ssofield] = i.value;
      await post('sso-provider', body);
    }
  });
  $('ssoLoginSave').addEventListener('click', () => post('sso-login', { on: $('ssoOn').value === 'true', localEnabled: $('ssoLocal').value === 'true', publicUrl: $('ssoUrl').value, sessionHours: $('ssoHours').value }));
  $('ssoRoleRows').addEventListener('input', (e) => { const i = e.target.dataset.rg ?? e.target.dataset.rr; if (i === undefined) return; roleRows[i][e.target.dataset.rg !== undefined ? 'group' : 'role'] = e.target.value; });
  $('ssoRoleRows').addEventListener('change', (e) => { if (e.target.dataset.rr !== undefined) roleRows[e.target.dataset.rr].role = e.target.value; });
  $('ssoRoleRows').addEventListener('click', (e) => { const b = e.target.closest('button[data-rdel]'); if (b) { roleRows.splice(Number(b.dataset.rdel), 1); renderSso(); } });
  $('ssoRoleAdd').addEventListener('click', () => { roleRows.push({ group: '', role: 'it' }); renderSso(); });
  $('ssoRolesSave').addEventListener('click', async () => { const j = await post('sso-roles', { roleMap: roleRows, defaultRole: $('ssoDefault').value }); if (j) { roleRows = null; renderSso(); } });

  $('slackSave').addEventListener('click', async () => { const j = await post('chat', { slackBot: $('slackBot').value, slackApp: $('slackApp').value, channels: $('slackChannels').value }); if (j) { $('slackBot').value = ''; $('slackApp').value = ''; restartWhy.add('Slack changed'); showRestart(); } });
  $('teamsSave').addEventListener('click', async () => { const j = await post('chat', { teamsWebhook: $('teamsHook').value, readReplies: $('teamsRead').checked }); if (j) { $('teamsHook').value = ''; restartWhy.add('Teams changed'); showRestart(); } });
  $('staffSave').addEventListener('click', () => post('chat', { staff: $('chatStaff').value }));
  $('hookSave').addEventListener('click', async () => { if (!$('hookOut').value.trim()) { toast('Type the addresses first.', true); return; } const j = await post('chat', { outgoing: $('hookOut').value }); if (j) { $('hookOut').value = ''; restartWhy.add('webhooks changed'); showRestart(); } });
  $('hookSecret').addEventListener('click', async (e) => {
    if (!confirmBox('Make a new webhook secret? Tools using the old one stop working.', e.target)) return;
    const j = await post('chat', { newWebhookSecret: true });
    if (j?.secret) { const o = $('hookSecretOut'); o.dataset.shown = '1'; o.innerHTML = `New secret (shown once, copy it now): <code style="user-select:all">${esc(j.secret)}</code>`; restartWhy.add('webhook secret changed'); showRestart(); }
  });
  $('restartBtn2').addEventListener('click', () => $('restartBtn').click());
  $('restartBtn').addEventListener('click', async () => {
    // agents still working: the first click says who, a second one restarts anyway
    const force = !!$('restartBtn').dataset.force;
    const j = await post('restart', { force });
    if (j?.busy) { for (const id of ['restartBtn', 'restartBtn2']) { const b = $(id); b.dataset.force = '1'; b.textContent = 'Restart anyway'; setTimeout(() => { delete b.dataset.force; b.textContent = 'Restart the team'; }, 10000); } }
    if (j?.ok) { $('restartBanner').hidden = true; restartWhy = new Set(); setTimeout(() => location.reload(), 30000); }
  });

  // Update & restart > Update the server: current vs latest on GitHub, then one click installs it
  async function checkUpdate() {
    $('updateState').innerHTML = tag('info', 'Checking…'); $('updateBtn').hidden = true;
    try {
      const r = await fetch('/api/settings/update-check', { method: 'POST', headers: { 'content-type': 'application/json', 'x-vit-settings': '1' }, body: '{}' });
      const j = await r.json();
      if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
      $('updateNote').innerHTML = `This server runs version <b>${esc(j.current)}</b>. The latest on GitHub (<a href="${esc(j.url)}" target="_blank" rel="noopener">${esc(j.repo)}</a>) is <b>${esc(j.latest)}</b>.`;
      $('updateState').innerHTML = j.available ? tag('warn', `Update available: ${j.latest}`) : tag('ok', 'Up to date');
      $('updateNotes').textContent = j.notes || ''; $('updateNotes').hidden = !(j.available && j.notes);
      $('updateBtn').textContent = `Update to ${j.latest}`; $('updateBtn').hidden = !j.available;
    } catch (e) { $('updateState').innerHTML = tag('bad', 'Could not check'); $('updateNote').textContent = 'Could not check for updates: ' + e.message; }
  }
  $('updateCheck').addEventListener('click', checkUpdate);
  $('updateBtn').addEventListener('click', async (e) => {
    const b = $('updateBtn'), force = !!b.dataset.force;
    if (!force && !confirmBox(`${b.textContent}? The team restarts afterwards.`, e.target)) return;
    b.disabled = true; $('updateState').innerHTML = tag('info', 'Updating…');
    const j = await post('update', { force });
    b.disabled = false;
    if (j?.busy) { b.dataset.force = '1'; b.textContent = 'Update anyway'; setTimeout(() => { delete b.dataset.force; checkUpdate(); }, 10000); return; }
    if (j?.ok) { $('updateState').innerHTML = tag('ok', `Updated to ${j.to}`); b.hidden = true; if (j.restarting) setTimeout(() => location.reload(), 30000); }
    else checkUpdate();
  });
  // Report a problem: sends the words (and, if ticked, the recent logs) to the developer's receiver
  function renderReport() {
    $('reportForm').hidden = !S.devReports;
    $('reportLink').hidden = !S.devReports;
    if (!S.devReports) $('reportNote').textContent = 'Problem reports to the developer are switched off on this server (VIT_DEV_REPORT_URL).';
  }
  $('reportLink').addEventListener('click', () => setTimeout(() => { $('reportPanel').scrollIntoView({ block: 'center' }); $('reportText').focus(); }, 50));
  $('reportSend').addEventListener('click', async () => {
    const btn = $('reportSend');
    btn.disabled = true;
    const r = await post('report-problem', { text: $('reportText').value, page: location.hash.slice(1) || 'settings', logs: $('reportLogs').checked });
    btn.disabled = false;
    if (r) $('reportText').value = '';
  });

  checkUpdate();

  load().catch((e) => { $('loadMsg').textContent = 'Could not load settings: ' + e.message; });
}
