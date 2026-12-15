#!/usr/bin/env node
// Sets up a Virtual IT Team sandbox, like Shadow Manager's setup_sandbox.py. Run it once in the sandbox folder
// (a copy of the master code, e.g. /Volumes/docker/vit-sandbox):   node deploy/sandbox/setup.mjs
//
// It names the containers and the Tailscale address after the folder, writes docker-compose.yaml and
// tailscale/serve.json, and makes .env for a sandbox: the demo company, simulated connections, Settings on,
// random secrets (never printed) and the admin login (asks for the password and keeps only its hash).
// Running it again changes nothing that is already set.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.cwd();
if (!fs.existsSync(path.join(root, 'office/server.mjs')) || !fs.existsSync(path.join(root, '.env.example'))) {
  console.error('Run this in the sandbox folder (a copy of the Virtual IT Team code), e.g. cd /Volumes/docker/vit-sandbox');
  process.exit(1);
}
const name = path.basename(root).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'vit-sandbox';
// --funnel: open it to the internet through Tailscale Funnel (the office's own sign-in, with 2FA for senior IT, still guards it)
const funnel = process.argv.includes('--funnel');
const fill = (t) => t.replaceAll('{{NAME}}', name).replace('"AllowFunnel": { "${TS_CERT_DOMAIN}:443": false }', `"AllowFunnel": { "\${TS_CERT_DOMAIN}:443": ${funnel} }`);
const rnd = (n = 32) => crypto.randomBytes(n).toString('base64url');

// 1. docker-compose.yaml and tailscale/serve.json, named after this folder
const compose = path.join(root, 'docker-compose.yaml');
const wroteCompose = !fs.existsSync(compose);
if (wroteCompose) fs.writeFileSync(compose, fill(fs.readFileSync(path.join(here, 'docker-compose.template.yaml'), 'utf8')));
const serve = path.join(root, 'tailscale/serve.json');
const wroteServe = !fs.existsSync(serve);
if (wroteServe) {
  fs.mkdirSync(path.join(root, 'tailscale/state'), { recursive: true });
  fs.writeFileSync(serve, fill(fs.readFileSync(path.join(here, 'serve.template.json'), 'utf8')));
}

// 2. .env for a sandbox: keep anything already set
const { updateEnv } = await import(path.join(root, 'scripts/connect.mjs'));
const envFile = path.join(root, '.env');
let env = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : fs.readFileSync(path.join(root, '.env.example'), 'utf8');
const get = (k) => (env.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1]?.trim() || '';
const set = {};
// a new .env gets all of these; an existing one only the ones it leaves empty
const fresh = !fs.existsSync(envFile);
const defaults = { VIT_SANDBOX_DAYS: '10', VIT_SEED_DEMO: 'true', VIT_SETTINGS: 'on', VIT_SETTINGS_USERS: 'admin', VIT_OFFICE_LOGIN: 'on', VIT_JIRA_COPY: 'false', VIT_JIRA_INTAKE: 'false' };
for (const [k, v] of Object.entries(defaults)) if (fresh || !get(k)) set[k] = v;
for (const k of ['VIT_SESSION_SECRET', 'WEBHOOK_SECRET']) if (!get(k)) set[k] = rnd();
let n = Object.keys(set).length;

if (!get('VIT_ADMIN_PASSWORD_HASH')) {
  if (process.stdin.isTTY) {
    const { hashPassword } = await import(path.join(root, 'office/auth.mjs'));
    const pw = await askHidden(`Password for the sandbox's admin login (user "${get('VIT_ADMIN_USER') || 'admin'}", 12+ characters): `);
    if (pw.length >= 12) { set.VIT_ADMIN_USER = get('VIT_ADMIN_USER') || 'admin'; set.VIT_ADMIN_PASSWORD_HASH = hashPassword(pw); n++; }
    else console.log('Too short; no login set. Run again, or later: sh scripts/host-password.sh');
  } else console.log('No admin login yet: run  sh scripts/host-password.sh  in this folder to set one.');
}
if (Object.keys(set).length) fs.writeFileSync(envFile, updateEnv(env, set), { mode: 0o600 });

console.log(`Sandbox "${name}":`);
console.log(wroteCompose ? '  docker-compose.yaml written.' : '  docker-compose.yaml already there; nothing changed.');
console.log(wroteServe ? '  tailscale/serve.json written.' : '  tailscale/serve.json already there; nothing changed.');
console.log(n ? `  Filled in ${n} value(s) in .env (secrets are not shown).` : '  .env already set up; nothing changed.');
const hasClaude = /^(ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN)=\S+/m.test(fs.readFileSync(envFile, 'utf8'));
console.log(`
Next:
  1. Paste a Tailscale auth key into TS_AUTHKEY in docker-compose.yaml.${hasClaude ? '' : `
  2. So agents can work: add CLAUDE_CODE_OAUTH_TOKEN (from: claude setup-token) or ANTHROPIC_API_KEY to .env.`}
  ${hasClaude ? 2 : 3}. Create the Docker project from this folder (UGOS: Docker > Project > Create, path ${root}).
  Then open https://${name}.<your-tailnet>.ts.net and sign in.${funnel ? ' Funnel is on: the address works from anywhere, not only on your tailnet.' : ''}`);

function askHidden(q) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(q); };
    rl.question(q, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}
