import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from '../mcp/servicedesk/backends/local.mjs';
import { createEndpoints, openEndpointProject, cmpVersion } from '../mcp/integrations/endpoints.mjs';
import { parseFeed, patchStatus, normaliseSofa } from '../mcp/integrations/feeds.mjs';
const offline = async () => { throw new Error('offline'); };
import { findTicketWork } from '../mcp/servicedesk/conversation.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function setup() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-ep-'));
  fs.mkdirSync(path.join(d, 'mock'), { recursive: true });
  for (const f of ['endpoints.json', 'feeds.json']) fs.copyFileSync(path.join(root, 'data-examples/mock', f), path.join(d, 'mock', f));
  return { d, ep: createEndpoints({ env: {}, dataDir: d, configDir: path.join(root, 'config'), fetchImpl: offline }), sd: createLocalBackend({ dataDir: d, kbDir: path.join(d, 'kb') }) };
}

test('versions compare numerically', () => {
  assert.equal(cmpVersion('10.0.19045', '10.0.22631'), -1);
  assert.equal(cmpVersion('15.1', '14.0'), 1);
  assert.equal(cmpVersion('14.0', '14'), 0);
});

test('review finds unused configs, stale devices and out-of-date settings', async () => {
  const { ep } = setup();
  const r = await ep.review();
  const keys = r.findings.map((f) => f.key);
  for (const k of ['unused:cfg-3', 'unused:cfg-4', 'errors:cfg-2', 'old:cfg-5', 'minos:cfg-5', 'stale:dev-5', 'stale:dev-6', 'os:dev-3', 'unsupported:dev-4', 'enc:dev-4', 'patch:dev-2:27.2.1', 'patch:dev-7:26.7.3', 'cert:Apple MDM push certificate'])
    assert.ok(keys.includes(k), k);
  assert.ok(!keys.includes('stale:dev-1'));
  assert.ok(!keys.some((k) => k.startsWith('patch:dev-1')), 'up-to-date Mac has nothing to patch');
  assert.ok(!keys.includes('os:dev-4'), 'unsupported replaces the minimum-OS item');
  assert.equal(r.findings.find((f) => f.key === 'patch:dev-7:26.7.3').area, 'Security');
  assert.ok(!keys.some((k) => k.startsWith('cert:Apple Business')));
  assert.equal(r.source, 'simulated');
});

test('findings become one project ticket with a checklist; re-runs add only new items', async () => {
  const { ep, sd } = setup();
  const r = await ep.review();
  const p1 = await openEndpointProject(sd, { findings: r.findings.filter((f) => f.key !== 'unused:cfg-4') });
  assert.equal(p1.created, true);
  assert.equal(p1.added, r.findings.length - 1);
  const subs = sd.listSubtasks(p1.project);
  assert.equal(subs.length, r.findings.length - 1);
  assert.ok(subs.every((s) => s.assignee === 'it-admin'));
  const p2 = await openEndpointProject(sd, { findings: r.findings });
  assert.equal(p2.project, p1.project);
  assert.equal(p2.added, 1);
  assert.equal((await findTicketWork(sd, { tickets: [], replies: {} })).length, 0, 'the project is for a person, not sent to triage');
});

test('feeds: RSS and Atom parse, SOFA patch status', () => {
  const rss = parseFeed('<rss><channel><item><title><![CDATA[Intune &amp; macOS]]></title><link>https://a/1</link><pubDate>Mon, 30 Nov 2026 10:00:00 GMT</pubDate><description>&lt;p&gt;Hello&lt;/p&gt;</description></item></channel></rss>');
  assert.deepEqual([rss[0].title, rss[0].link, rss[0].date.slice(0, 10), rss[0].summary], ['Intune & macOS', 'https://a/1', '2026-11-30', 'Hello']);
  const atom = parseFeed('<feed><entry><title>Jamf</title><link href="https://b/2"/><updated>2026-12-01T00:00:00Z</updated><summary>x</summary></entry></feed>');
  assert.equal(atom[0].link, 'https://b/2');
  const now = new Date().toISOString();
  const sofa = normaliseSofa('macOS', { OSVersions: [
    { OSVersion: 'Golden Gate 27', Latest: { ProductVersion: '27.2.1', ReleaseDate: now }, SecurityReleases: [{ ProductVersion: '27.2.1', ReleaseDate: now, CVEs: { a: true }, ActivelyExploitedCVEs: ['CVE-1'] }, { ProductVersion: '27.2', ReleaseDate: now, CVEs: {}, ActivelyExploitedCVEs: [] }] },
    { OSVersion: 'Ventura 13', Latest: { ProductVersion: '13.7.8', ReleaseDate: '2025-01-01T00:00:00Z' }, SecurityReleases: [] }] });
  assert.deepEqual(patchStatus(sofa, '27.2').exploited, ['CVE-1']);
  assert.equal(patchStatus(sofa, '27.2.1').behind, 0);
  assert.equal(patchStatus(sofa, '13.6').supported, false);
  assert.equal(patchStatus(sofa, '11.7').supported, false);
});

test('weekly updates digest falls back to the simulated feeds offline', async () => {
  const { ep } = setup();
  const u = await ep.updates({ days: 7 });
  assert.equal(u.source, 'simulated');
  assert.ok(u.news.some((n) => n.vendor === 'Jamf') && u.news.some((n) => n.vendor === 'Okta') && u.news.some((n) => n.vendor === 'MacAdmins'));
  assert.ok(u.apple_releases.some((a) => a.version === '27.2.1' && a.actively_exploited.length === 1));
  assert.ok(u.failed.length > 0);
});

test('Jamf Pro live: computers, mobile devices and profile scope are read', async () => {
  const { d } = setup();
  const seen = [];
  const res = (j) => ({ ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) });
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url.endsWith('/api/oauth/token')) return res({ access_token: 't', expires_in: 300 });
    if (url.includes('/api/v1/computers-inventory')) return res({ results: [
      { id: 1, general: { name: 'OLD-MAC', lastContactTime: new Date(Date.now() - 30 * 864e5).toISOString() }, operatingSystem: { version: '27.2.1' }, diskEncryption: { bootPartitionEncryptionDetails: { partitionFileVault2State: 'ENCRYPTED' } }, userAndLocation: { email: 'a@x.com' } },
      { id: 2, general: { name: 'NO-FV', lastContactTime: new Date().toISOString() }, operatingSystem: { version: '27.2.1' }, diskEncryption: { bootPartitionEncryptionDetails: { partitionFileVault2State: 'UNENCRYPTED' } }, userAndLocation: {} }] });
    if (url.includes('/api/v2/mobile-devices?')) return res({ results: [{ id: 9, name: 'iPad' }] });
    if (url.includes('/api/v2/mobile-devices/9/detail')) return res({ osVersion: '27.2.1', lastInventoryUpdateTimestamp: new Date().toISOString() });
    if (url.endsWith('/JSSResource/osxconfigurationprofiles')) return res({ os_x_configuration_profiles: [{ id: 5, name: 'Old Wi-Fi' }, { id: 6, name: 'FileVault' }] });
    if (url.endsWith('/JSSResource/osxconfigurationprofiles/id/5')) return res({ os_x_configuration_profile: { general: { name: 'Old Wi-Fi' }, scope: { all_computers: false, computers: [], computer_groups: [] } } });
    if (url.endsWith('/JSSResource/osxconfigurationprofiles/id/6')) return res({ os_x_configuration_profile: { general: { name: 'FileVault' }, scope: { all_computers: true } } });
    if (url.endsWith('/JSSResource/mobiledeviceconfigurationprofiles')) return res({ configuration_profiles: [] });
    throw new Error('offline');
  };
  const ep = createEndpoints({ env: { JAMF_MODE: 'live', JAMF_URL: 'https://acme.jamfcloud.com/', JAMF_CLIENT_ID: 'id', JAMF_CLIENT_SECRET: 's' }, dataDir: d, configDir: path.join(root, 'config'), fetchImpl });
  assert.equal(ep.mode, 'live (Jamf Pro)');
  const r = await ep.review();
  assert.equal(r.source, 'jamf');
  assert.equal(r.devices, 3);
  const keys = r.findings.map((f) => f.key);
  for (const k of ['unused:jamf-macOS-5', 'stale:jamf-c-1', 'enc:jamf-c-2']) assert.ok(keys.includes(k), k);
  assert.ok(!keys.includes('unused:jamf-macOS-6'));
  assert.ok(seen.every((u) => u.startsWith('https://acme.jamfcloud.com/') || u.includes('sofafeed') || !u.includes('jamfcloud')));
});
