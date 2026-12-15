// A small Microsoft Entra client for groups and members, used by the Microsoft MCP server.
// It has its own keys (MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET), so it can work on the real Entra
// while the rest of the team stays in simulation. It can't reset passwords or change settings, and it deletes a group only
// for a change senior IT approved. Entra app permissions it needs: Group.Create, GroupMember.ReadWrite.All, User.Read.All
// (application); deleting groups also needs Group.ReadWrite.All.
const SELECT = 'id,displayName,description,securityEnabled,mailEnabled,groupTypes,isAssignableToRole,onPremisesSyncEnabled,createdDateTime';
const q = (s) => encodeURIComponent(String(s).replace(/'/g, "''"));
const REF = (id) => ({ '@odata.id': `https://graph.microsoft.com/v1.0/directoryObjects/${id}` });

export function createEntra({ env = process.env, fetchImpl = fetch } = {}) {
  const missing = ['MS_TENANT_ID', 'MS_CLIENT_ID', 'MS_CLIENT_SECRET'].filter((k) => !env[k]);
  let token = null;
  async function signIn() {
    if (missing.length) throw new Error(`The Microsoft connection isn't set up yet. Senior IT needs to add ${missing.join(', ')} in Settings > Keys.`);
    if (token && token.exp > Date.now() + 60e3) return token.value;
    const r = await fetchImpl(`https://login.microsoftonline.com/${env.MS_TENANT_ID}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: env.MS_CLIENT_ID, client_secret: env.MS_CLIENT_SECRET, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Microsoft didn't accept the keys: ${String(j.error_description || r.status).split(/\r?\n/)[0]}`);
    token = { value: j.access_token, exp: Date.now() + (j.expires_in || 3000) * 1000 };
    return token.value;
  }
  async function graph(method, p, body, allow = []) {
    const r = await fetchImpl(`https://graph.microsoft.com/v1.0${p}`, { method, headers: { authorization: `Bearer ${await signIn()}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const t = r.status === 204 ? '' : await r.text();
    if (r.ok) return t ? JSON.parse(t) : null;
    if (allow.includes(r.status)) return { failed: r.status, text: t };
    let why = t.slice(0, 300); try { why = JSON.parse(t).error.message; } catch {}
    throw new Error(r.status === 403 ? `Microsoft refused this (403): ${why} The Entra app is probably missing a permission or admin consent.` : `Microsoft ${method} ${p.split('?')[0]} failed (${r.status}): ${why}`);
  }
  const person = (u) => ({ id: u.id, name: u.displayName, email: u.mail || u.userPrincipalName, sign_in: u.userPrincipalName, enabled: u.accountEnabled, department: u.department || null });

  const self = {
    configured: !missing.length, missing,
    async status() {
      if (missing.length) return { connected: false, missing_keys: missing };
      // what the key can really do: the permissions Microsoft put in the token
      const t = await signIn();
      let roles = []; try { roles = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).roles || []; } catch {}
      const need = ['Group.Create', 'GroupMember.ReadWrite.All', 'User.Read.All'];
      return { connected: true, live: true, permissions: roles, missing_permissions: need.filter((x) => !roles.includes(x)), can_delete_groups: roles.includes('Group.ReadWrite.All'), more_than_needed: roles.filter((x) => ![...need, 'Group.ReadWrite.All'].includes(x)) };
    },
    async findUser(who) {
      const sel = '$select=id,displayName,mail,userPrincipalName,accountEnabled,department', w = String(who || '').trim();
      if (!w) throw new Error('Who? Give an email or a full name.');
      if (w.includes('@')) {
        const u = await graph('GET', `/users/${encodeURIComponent(w)}?${sel}`, null, [404, 400]);
        if (u?.id) return person(u);
      }
      const r = await graph('GET', `/users?$filter=${w.includes('@') ? `mail eq '${q(w)}'` : `displayName eq '${q(w)}'`}&${sel}`);
      if (r.value.length > 1) throw new Error(`More than one person matches "${w}": ${r.value.map((u) => u.userPrincipalName).join(', ')}. Use the sign-in name.`);
      return r.value[0] ? person(r.value[0]) : null;
    },
    async searchGroups(text = '') { return (await graph('GET', `/groups?$select=${SELECT}&$top=50${text ? `&$filter=startswith(displayName,'${q(text)}')` : ''}`)).value; },
    async findGroup(name) {
      const r = (await graph('GET', `/groups?$filter=displayName eq '${q(name)}'&$select=${SELECT}`)).value;
      if (r.length > 1) throw new Error(`Entra has ${r.length} groups called "${name}". A person needs to sort that out first.`);
      return r[0] || null;
    },
    getGroup: (id) => graph('GET', `/groups/${id}?$select=${SELECT}`),
    async getGroupOrNull(id) { const g = await graph('GET', `/groups/${id}?$select=${SELECT}`, null, [404]); return g?.failed ? null : g; },
    async deleteGroup(id) { return (await graph('DELETE', `/groups/${id}`, null, [404]))?.failed ? 'already gone, nothing deleted' : 'deleted (can be restored from Deleted groups for 30 days)'; },
    async members(id) {
      const r = await graph('GET', `/groups/${id}/members?$select=id,displayName,mail,userPrincipalName&$top=999`);
      return { people: r.value.map((m) => ({ id: m.id, name: m.displayName, email: m.mail || m.userPrincipalName })), more: !!r['@odata.nextLink'] };
    },
    async createGroup({ name, description, owner_id }) {
      const nick = name.replace(/[^a-z0-9-]/gi, '').slice(0, 60) || 'group';
      return graph('POST', '/groups', { displayName: name, description: String(description || name).slice(0, 1000), mailEnabled: false, mailNickname: nick, securityEnabled: true, ...(owner_id ? { 'owners@odata.bind': [`https://graph.microsoft.com/v1.0/users/${owner_id}`] } : {}) });
    },
    async addMember(groupId, userId) {
      const r = await graph('POST', `/groups/${groupId}/members/$ref`, REF(userId), [400]);
      if (r?.failed && !/already exist/i.test(r.text)) throw new Error(`Microsoft refused to add them: ${r.text.slice(0, 200)}`);
      return r?.failed ? 'already a member' : 'added';
    },
    async removeMember(groupId, userId) { return (await graph('DELETE', `/groups/${groupId}/members/${userId}/$ref`, null, [404]))?.failed ? 'was not a member' : 'removed'; },
  };
  return self;
}
