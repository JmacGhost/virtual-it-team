import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createNetwork, openNetworkProject } from '../mcp/network/network.mjs';
import { findTicketWork } from '../mcp/servicedesk/conversation.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configDir = path.join(root, 'config');
function setup(env = {}, fetchImpl) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-net-'));
  fs.mkdirSync(path.join(d, 'mock'), { recursive: true });
  fs.copyFileSync(path.join(root, 'data-examples/mock/network.json'), path.join(d, 'mock/network.json'));
  return { d, net: createNetwork({ env, dataDir: d, configDir, fetchImpl }), sd: createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') }) };
}

test('network review finds offline APs, firmware, busy APs and weak Wi-Fi', async () => {
  const { net } = setup();
  assert.equal(net.mode, 'simulated');
  const r = await net.review();
  const keys = r.findings.map((f) => f.key);
  for (const k of ['offline:unifi-ldn-ap3', 'firmware:unifi-ldn-sw1:7.1.26', 'busy:unifi-ldn-ap2', 'psk:unifi-london:Contoso', 'guest:unifi-london:Contoso-Guest', 'open:meraki-manchester:Printers', 'firmware:panos-fw-ldn:10.2.9'])
    assert.ok(keys.includes(k), k);
  assert.ok(!keys.some((k) => k.includes('Contoso-Corp')), 'WPA3-Enterprise staff Wi-Fi is fine');
  assert.ok(!keys.includes('guest:meraki-manchester:Contoso-Guest'), 'isolated guest Wi-Fi is fine');
  const one = await net.review({ site: 'manchester' });
  assert.ok(one.findings.every((f) => f.site === 'Manchester office'));
});

test('a Wi-Fi project is one ticket with check-and-pass subtasks; re-runs add only new items', async () => {
  const { net, sd } = setup();
  const p1 = await openNetworkProject(sd, { configDir, site: 'Leeds office', template: 'new-site-wifi', notes: '40 people, 2 floors', due: '2027-03-01' });
  assert.equal(p1.created, true);
  assert.equal(p1.added, 12);
  const subs = sd.listSubtasks(p1.project);
  assert.ok(subs.every((s) => /Checked and passed when:/.test(s.description)));
  assert.match(sd.getTicket(p1.project).description, /Target date: 2027-03-01/);
  const p2 = await openNetworkProject(sd, { configDir, site: 'Leeds office', template: 'new-site-wifi' });
  assert.equal(p2.project, p1.project);
  assert.equal(p2.added, 0);
  const r = await net.review({ site: 'London' });
  const p3 = await openNetworkProject(sd, { configDir, site: 'London office', template: 'network-review', findings: r.findings });
  assert.equal(p3.added, 1 + r.findings.length);
  await assert.rejects(openNetworkProject(sd, { configDir, site: 'x', template: 'nope' }), /Unknown template/);
  assert.equal((await findTicketWork(sd, { tickets: [], replies: {} })).length, 0, 'projects are for a person, not sent to triage');
});

test('Meraki live: networks, device status and SSID security are read', async () => {
  const res = (j) => ({ ok: true, status: 200, text: async () => JSON.stringify(j) });
  const seen = [];
  const fetchImpl = async (url, o) => {
    seen.push([url, o.headers.authorization]);
    if (url.includes('/networks?')) return res([{ id: 'N1', name: 'Paris office', productTypes: ['wireless', 'appliance'] }]);
    if (url.includes('/devices/statuses')) return res([{ serial: 'A', status: 'online' }, { serial: 'B', status: 'offline', lastReportedAt: '2026-12-01T10:00:00Z' }]);
    if (url.includes('/organizations/O1/devices?')) return res([{ serial: 'A', name: 'PAR-MR-1', model: 'MR57', networkId: 'N1', productType: 'wireless', firmware: 'wireless-31-1' }, { serial: 'B', name: 'PAR-MR-2', model: 'MR57', networkId: 'N1', productType: 'wireless' }]);
    if (url.includes('/networks/N1/wireless/ssids')) return res([{ name: 'Corp', enabled: true, authMode: '8021x-radius', wpaEncryptionMode: 'WPA3 only' }, { name: 'Lobby', enabled: true, authMode: 'open', ipAssignmentMode: 'Bridge mode' }, { name: 'Unused', enabled: false, authMode: 'open' }]);
    throw new Error('unexpected ' + url);
  };
  const { net } = setup({ MERAKI_MODE: 'live', MERAKI_API_KEY: 'k', MERAKI_ORG_ID: 'O1' }, fetchImpl);
  assert.equal(net.mode, 'live (meraki)');
  const s = await net.site('paris');
  assert.deepEqual(s.wifi.map((w) => [w.ssid, w.security]), [['Corp', 'wpa3-enterprise'], ['Lobby', 'open']]);
  const keys = (await net.review()).findings.map((f) => f.key);
  assert.deepEqual(keys.sort(), ['offline:meraki-B', 'open:meraki-N1:Lobby']);
  assert.ok(seen.every(([, a]) => a === 'Bearer k'));
});
