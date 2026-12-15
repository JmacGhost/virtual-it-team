// Threat intelligence for the Security Engineer: CISA Known Exploited Vulnerabilities matched against the
// tools this company runs (config/security-stack.json), plus security news feeds (config/security-feeds.json).
// Public sources, no keys. Offline: data/mock/security.json.
import path from 'node:path';
import { readJson } from '../integrations/lib.mjs';
import { createFeeds } from '../integrations/feeds.mjs';

const DAY = 864e5;
export const KEV_URL = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';

export function matchStack(v, stack) {
  const hay = `${v.vendorProject} ${v.product}`.toLowerCase();
  return stack.find((s) => (s.match || [s.vendor]).some((m) => hay.includes(String(m).toLowerCase()))) || null;
}

export function createIntel({ dataDir, configDir, fetchImpl = fetch }) {
  const stack = () => readJson(path.join(configDir, 'security-stack.json'), { stack: [] }).stack || [];
  const mock = () => readJson(path.join(dataDir, 'mock', 'security.json'), { kev: [], security_news: [] });
  const feeds = createFeeds({ dataDir, configDir, fetchImpl, file: 'security-feeds.json', mockNews: 'security_news', mockFile: 'security.json' });
  return {
    stack,
    // New CISA KEV entries in the last `days`, marked when they affect something in our stack.
    async kev({ days = 7, only_ours = false } = {}) {
      let list, source = 'live';
      try {
        const r = await fetchImpl(KEV_URL, { headers: { accept: 'application/json', 'user-agent': 'virtual-it-team/1.0' }, signal: AbortSignal.timeout(20000) });
        if (!r.ok) throw new Error(String(r.status));
        list = (await r.json()).vulnerabilities || [];
      } catch {
        source = 'simulated';
        list = (mock().kev || []).map(({ added_days_ago, ...v }) => ({ ...v, dateAdded: new Date(Date.now() - added_days_ago * DAY).toISOString().slice(0, 10) }));
      }
      const since = new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
      const st = stack();
      const recent = list.filter((v) => v.dateAdded >= since).map((v) => {
        const ours = matchStack(v, st);
        return { cve: v.cveID, vendor: v.vendorProject, product: v.product, name: v.vulnerabilityName, added: v.dateAdded, cisa_due: v.dueDate, ransomware: v.knownRansomwareCampaignUse === 'Known', action: v.requiredAction, affects_us: !!ours, our_tool: ours?.name || null, owner: ours?.owner || null };
      });
      return { source, days, total_new: recent.length, affecting_us: recent.filter((v) => v.affects_us).length, vulnerabilities: only_ours ? recent.filter((v) => v.affects_us) : recent };
    },
    news: ({ days = 7 } = {}) => feeds.updates({ days }),
  };
}
