#!/usr/bin/env node
// Shows the secrets for a staged SSO app (OIDC client secret, test user's temporary password) on this machine only.
// They are never put in tickets. Usage: npm run sso-secret <app>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data/secrets');
const key = String(process.argv[2] || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.startsWith('sso-')) : [];
if (!key) { console.log(files.length ? `Apps: ${files.map((f) => f.slice(4, -5)).join(', ')}\nUsage: npm run sso-secret <app>` : 'No SSO secrets saved yet.'); process.exit(0); }
const f = path.join(dir, `sso-${key}.json`);
if (!fs.existsSync(f)) { console.error(`Nothing saved for "${key}". Apps: ${files.map((x) => x.slice(4, -5)).join(', ') || 'none'}`); process.exit(1); }
console.log(fs.readFileSync(f, 'utf8'));
