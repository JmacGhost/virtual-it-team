// Weekly update feeds for the Infrastructure Engineer: vendor blogs and release notes (RSS/Atom), plus the
// MacAdmins SOFA feed of Apple OS releases and the security fixes in each. Read-only, public, no keys needed.
// If a feed can't be reached (offline, blocked), it's reported as failed and the simulated copy in
// data/mock/feeds.json is used for SOFA so the patch check still works.
import path from 'node:path';
import { readJson } from './lib.mjs';
import { cmpVersion } from './version.mjs';

const DAY = 864e5;
const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", '#039': "'", '#8217': "'", '#8216': "'", '#8220': '"', '#8221': '"', '#8211': '-', '#8212': '-', '#038': '&' };
const decode = (s) => s.replace(/&(#?\w+);/g, (m, e) => ENT[e] ?? m);
const unxml = (s = '') => decode(decode(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'))).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const tag = (xml, t) => { const m = xml.match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, 'i')); return m ? m[1] : ''; };

// Minimal RSS 2.0 / Atom parser: title, link, date, summary.
export function parseFeed(xml) {
  const out = [];
  for (const m of xml.matchAll(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi)) {
    const x = m[0];
    const link = unxml(tag(x, 'link')) || (x.match(/<link[^>]*href="([^"]+)"/i) || [])[1] || unxml(tag(x, 'guid'));
    const date = unxml(tag(x, 'pubDate') || tag(x, 'updated') || tag(x, 'published') || tag(x, 'dc:date'));
    out.push({ title: unxml(tag(x, 'title')), link, date: date && !isNaN(Date.parse(date)) ? new Date(date).toISOString() : null, summary: unxml(tag(x, 'description') || tag(x, 'summary') || tag(x, 'content')).slice(0, 280) });
  }
  return out;
}

// SOFA -> { platform, majors: [{ major, name, latest, released, supported, releases: [{ version, released, cves, exploited: [] }] }] }
export function normaliseSofa(platform, j) {
  return {
    platform,
    majors: (j.OSVersions || []).map((o) => {
      const releases = (o.SecurityReleases || []).map((s) => ({ version: s.ProductVersion, released: s.ReleaseDate, cves: Object.keys(s.CVEs || {}).length, exploited: s.ActivelyExploitedCVEs || [] }));
      const latest = o.Latest?.ProductVersion || releases[0]?.version;
      const released = o.Latest?.ReleaseDate || releases[0]?.released;
      return { major: String(latest || '').split('.')[0], name: o.OSVersion, latest, released, releases };
    }),
  };
}

// What a device on `version` is missing: newer releases of its major, and how many actively exploited fixes they carry.
// supported=false when Apple hasn't shipped a security update for that major in over a year.
export function patchStatus(sofa, version) {
  if (!sofa || !version) return null;
  const major = String(version).split('.')[0];
  const m = sofa.majors.find((x) => x.major === major);
  const newestMajor = sofa.majors.map((x) => x.major).sort((a, b) => cmpVersion(b, a))[0];
  if (!m) return { major, supported: false, latest: null, behind: 0, exploited: [], newest_major: newestMajor };
  const missing = m.releases.filter((r) => cmpVersion(r.version, version) > 0);
  const supported = Date.now() - Date.parse(m.released) < 365 * DAY;
  return { major, name: m.name, supported, latest: m.latest, behind: missing.length, exploited: [...new Set(missing.flatMap((r) => r.exploited))], newest_major: newestMajor };
}

// data/mock/feeds.json keeps release dates as days ago, so the simulated data never goes stale.
const ago = (d) => new Date(Date.now() - (d || 0) * DAY).toISOString();
const simulated = (platform, m) => ({ platform, majors: m.majors.map((x) => ({ ...x, released: ago(x.released_days_ago), releases: x.releases.map((r) => ({ version: r.version, released: ago(r.released_days_ago), cves: r.cves || 0, exploited: r.exploited || [] })) })) });

export function createFeeds({ dataDir, configDir, fetchImpl = fetch, extra = async () => [], file = 'update-feeds.json', mockNews = 'news', mockFile = 'feeds.json' }) {
  const cfg = () => ({ days: 7, per_feed: 8, feeds: [], ...readJson(path.join(configDir, file), {}) });
  const mock = () => readJson(path.join(dataDir, 'mock', mockFile), { sofa: {}, news: [] });
  const get = async (url, as) => {
    const r = await fetchImpl(url, { headers: { 'user-agent': 'virtual-it-team-feeds/1.0', accept: as === 'json' ? 'application/json' : 'application/rss+xml, application/atom+xml, application/xml, text/xml' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return as === 'json' ? r.json() : r.text();
  };
  let sofaCache = null;

  // Apple OS release data, keyed by platform (macOS, iOS). Falls back to the simulated copy offline.
  async function sofa() {
    if (sofaCache && sofaCache.at > Date.now() - 3600e3) return sofaCache.data;
    const out = { source: 'live' };
    for (const f of cfg().feeds.filter((x) => x.type === 'sofa')) {
      try { out[f.platform] = normaliseSofa(f.platform, await get(f.url, 'json')); }
      catch { const m = mock().sofa?.[f.platform]; if (m) { out[f.platform] = simulated(f.platform, m); out.source = 'simulated'; } }
    }
    sofaCache = { at: Date.now(), data: out };
    return out;
  }

  return {
    sofa,
    // The weekly digest: what changed in the last `days` days, per vendor. Items only; the agent decides what matters.
    async updates({ days } = {}) {
      const c = cfg(); const since = Date.now() - (days || c.days) * DAY;
      const feeds = [], failed = [];
      let news = [];
      for (const f of c.feeds.filter((x) => x.type !== 'sofa')) {
        try {
          const items = parseFeed(await get(f.url, 'text')).filter((i) => i.date && Date.parse(i.date) >= since).slice(0, c.per_feed);
          feeds.push({ vendor: f.vendor, name: f.name, items: items.length });
          news = news.concat(items.map((i) => ({ vendor: f.vendor, feed: f.name, ...i })));
        } catch (e) { failed.push({ vendor: f.vendor, name: f.name, error: String(e.message || e) }); }
      }
      try { const x = await extra(days || c.days); if (x.length) { news = news.concat(x); feeds.push({ vendor: 'Microsoft', name: 'Microsoft 365 Message Center', items: x.length }); } } catch (e) { failed.push({ vendor: 'Microsoft', name: 'Microsoft 365 Message Center', error: String(e.message || e) }); }
      let source = 'live';
      if (!feeds.length) { news = (mock()[mockNews] || []).map(({ days_ago, ...n }) => ({ ...n, date: ago(days_ago) })); source = 'simulated'; }
      const s = await sofa();
      const apple = [];
      for (const p of ['macOS', 'iOS']) for (const m of s[p]?.majors || []) for (const r of m.releases.filter((r) => Date.parse(r.released) >= since)) apple.push({ platform: p, version: r.version, released: r.released.slice(0, 10), security_fixes: r.cves, actively_exploited: r.exploited });
      news.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      return { days: days || c.days, source, apple_releases: apple, news, feeds, failed };
    },
  };
}
