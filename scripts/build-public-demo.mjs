#!/usr/bin/env node
// Builds a public, view-only copy of the 3D office: dist/public-demo/ (static files, no server).
// It shows the made-up demo company only: none of your data/, .env or tickets go in.
// Visitors can play the onboarding / offboarding demos, run an all hands and look at the ticket board,
// all inside their own browser. There is no chat and nothing that starts agents or uses Claude.
// Host the folder anywhere that serves static files (S3, GitHub Pages, Netlify, a Claude page).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pub = path.join(root, 'office', 'public');
const outArg = process.argv.slice(2).find((a) => !a.startsWith('--'));
const out = path.resolve(outArg || path.join(root, 'dist', 'public-demo'));
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const copy = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); };

// 1. the office code, styles and models (Kenney, CC0; their licence files go along)
for (const f of ['office3d.js', 'office3d.css']) copy(path.join(pub, f), path.join(out, f));
fs.cpSync(path.join(pub, 'models'), path.join(out, 'models'), { recursive: true });

// 2. three.js: only the files the office imports, and what those import
const threeDir = path.join(root, 'node_modules', 'three');
const seen = new Set();
function addThree(rel) {
  if (seen.has(rel)) return;
  seen.add(rel);
  const src = path.join(threeDir, rel);
  copy(src, path.join(out, 'vendor', 'three', rel));
  const code = fs.readFileSync(src, 'utf8');
  for (const m of code.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) {
    const spec = m[1];
    if (spec === 'three') addThree('build/three.module.js');
    else if (spec.startsWith('.')) addThree(path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)));
  }
}
addThree('build/three.module.js');
for (const m of fs.readFileSync(path.join(pub, 'office3d.js'), 'utf8').matchAll(/from 'three\/addons\/([^']+)'/g)) addThree('examples/jsm/' + m[1]);
copy(path.join(threeDir, 'LICENSE'), path.join(out, 'vendor', 'three', 'LICENSE'));

// 3. the demo company: team, roles, sample people and tickets (never your own data/)
const team = JSON.parse(fs.readFileSync(path.join(root, 'office', 'team.json'), 'utf8'));
const role = (id, fallback) => {
  const f = path.join(root, 'claude-config', 'dot-claude', 'agents', `${id}.md`);
  const m = fs.existsSync(f) && fs.readFileSync(f, 'utf8').match(/^description:\s*(.+)$/m);
  return m ? m[1].trim() : fallback || 'Planned role, not built yet.';
};
const agents = team.departments.flatMap((d) => d.agents.map((a) => ({ ...a, department: d.id, role: a.role || role(a.id), status: 'idle', activity: [] })));
const people = JSON.parse(fs.readFileSync(path.join(root, 'data-examples', 'hr', 'people.json'), 'utf8'));
const peopleList = (Array.isArray(people) ? people : people.people || []).filter((p) => p.status !== 'hired')
  .map((p) => ({ first_name: p.first_name, department: p.department, office: !!p.office_robot }));
// sample tickets, made the same way npm run seed makes them, in a throwaway folder
const { createLocalBackend } = await import(new URL('../mcp/servicedesk/backends/local.mjs', import.meta.url).href);
let tickets = [];
if (createLocalBackend) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-demo-'));
  const sd = createLocalBackend({ dataDir: tmp, kbDir: path.join(root, 'kb') });
  for (const s of [
    { summary: 'Outlook says Working offline', requester: 'sam@contoso.com', priority: 'P3', category: 'email-calendar', channel: 'email' },
    { summary: 'New phone, cannot approve sign-in', requester: 'priya@contoso.com', priority: 'P2', category: 'account-access', channel: 'teams' },
    { summary: 'How do I share a calendar with my team?', requester: 'lee@contoso.com', priority: 'P4', category: 'how-to', channel: 'portal' },
    { summary: 'VPN drops every few minutes at the Leeds office', requester: 'leo@contoso.com', priority: 'P2', category: 'network', channel: 'chat' },
    { summary: 'Request access to the Finance SharePoint', requester: 'mia@contoso.com', priority: 'P3', category: 'access-request', channel: 'portal' },
  ]) sd.createTicket(s);
  tickets = JSON.parse(fs.readFileSync(path.join(tmp, 'tickets.json'), 'utf8')).tickets.map(({ comments, ...t }) => ({ ...t, comment_count: comments.length }));
  fs.rmSync(tmp, { recursive: true, force: true });
}
const state = { company: team.company, departments: team.departments.map((d) => ({ id: d.id, name: d.name, color: d.color })), agents, feed: [], tickets };

// 4. the page: the office's own 3d.html with relative paths and the snapshot
const json = JSON.stringify({ state, people: peopleList }).replace(/</g, '\\u003c');
let html = fs.readFileSync(path.join(pub, '3d.html'), 'utf8')
  .replace(/<title>[^<]*<\/title>/, '<title>Virtual IT Team: 3D office demo</title>')
  .replace('href="/office3d.css"', 'href="office3d.css"')
  .replace('"/vendor/three/build/three.module.js"', '"./vendor/three/build/three.module.js"')
  .replace('"/vendor/three/examples/jsm/"', '"./vendor/three/examples/jsm/"')
  .replace(/<script type="module" src="\/office3d.js"><\/script>/, `<script>window.VIT_STATIC = ${json};</script>\n<script type="module" src="office3d.js"></script>`);
if (!html.includes('window.VIT_STATIC')) throw new Error('3d.html changed: could not add the demo snapshot');
// --pack: models inside models.js (for hosts that won't serve .glb files, such as a Claude page);
// --cdn: three.js from jsDelivr instead of vendor/
if (process.argv.includes('--pack')) {
  const packed = {};
  for (const f of fs.readdirSync(path.join(out, 'models'), { recursive: true })) if (f.endsWith('.glb')) {
    const rel = 'models/' + f.split(path.sep).join('/');
    packed[rel] = fs.readFileSync(path.join(out, rel)).toString('base64');
    fs.rmSync(path.join(out, rel));
  }
  fs.writeFileSync(path.join(out, 'models.js'), `window.VIT_MODELS = ${JSON.stringify(packed)};\n`);
  html = html.replace('<script>window.VIT_STATIC', '<script src="models.js"></script>\n<script>window.VIT_STATIC');
}
if (process.argv.includes('--cdn')) {
  const v = JSON.parse(fs.readFileSync(path.join(threeDir, 'package.json'), 'utf8')).version;
  html = html.replace('"./vendor/three/build/three.module.js"', `"https://cdn.jsdelivr.net/npm/three@${v}/build/three.module.js"`)
    .replace('"./vendor/three/examples/jsm/"', `"https://cdn.jsdelivr.net/npm/three@${v}/examples/jsm/"`);
  fs.rmSync(path.join(out, 'vendor'), { recursive: true, force: true });
}
fs.writeFileSync(path.join(out, 'index.html'), html);

const files = fs.readdirSync(out, { recursive: true }).filter((f) => fs.statSync(path.join(out, f)).isFile());
console.log(`Built the public demo in ${path.relative(process.cwd(), out) || out}: ${files.length} files, ${tickets.length} sample tickets, ${agents.length} agents.`);
console.log('Try it: npx serve ' + path.relative(process.cwd(), out) + '   (or upload the folder to any static host)');
