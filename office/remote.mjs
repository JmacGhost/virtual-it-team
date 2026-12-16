// The remote support helper's side of the office: MDM installers, enrolment, check-ins, answers and results.
// Computers call out to here; agents request and run sessions through the remote MCP server (mcp/remote/).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDeviceStore } from '../mcp/remote/store.mjs';
import { ticketLog } from '../mcp/remote/ticket-log.mjs';
import { readEnv } from '../scripts/connect.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.SERVICEDESK_DATA_DIR || path.join(root, 'data');
let store = null;
// the enrolment token is read from .env on each use, so setting it under Settings > Keys needs no restart
const envFile = path.join(root, '.env');
const env = { get VIT_DEVICE_ENROL_TOKEN() { return (fs.existsSync(envFile) && readEnv(fs.readFileSync(envFile, 'utf8')).VIT_DEVICE_ENROL_TOKEN) || process.env.VIT_DEVICE_ENROL_TOKEN || ''; } };
const devices = () => (store ||= createDeviceStore({ env, dataDir, log: ticketLog({ dataDir, kbDir: path.join(root, 'kb') }) }));

/** the installer with this office's address and the helper inside it */
export function installer(kind, baseUrl) {
  const [inst, helper] = { sh: ['install-mac.sh', 'vit-helper.sh'], ps1: ['install-windows.ps1', 'vit-helper.ps1'] }[kind];
  const read = (f) => fs.readFileSync(path.join(root, 'device-helper', f), 'utf8').replace(/\r\n/g, '\n').trimEnd();
  return read(inst).replace('__HELPER__', () => read(helper)).replaceAll('__VIT_URL__', () => baseUrl) + '\n';
}

/** the address computers use. A Tailscale address is always https, also when the proxy in front of us forgets to say so */
export const officeUrl = (headers, set = process.env.VIT_PUBLIC_URL) => (set || `${headers['x-forwarded-proto'] === 'https' || /\.ts\.net$/.test(headers.host || '') ? 'https' : 'http'}://${headers.host}`).replace(/\/+$/, '');

export async function handleDevice(req, res, url) {
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
  const kind = { '/device/install.sh': 'sh', '/device/install.ps1': 'ps1' }[url.pathname];
  if (kind && req.method === 'GET') {
    const base = officeUrl(req.headers);
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(installer(kind, base));
  }
  // the Mac login item profile for Jamf (no secrets in it)
  if (url.pathname === '/device/macos-login-item.mobileconfig' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/x-apple-aspen-config', 'content-disposition': 'attachment; filename="it-support-helper-login-item.mobileconfig"' });
    return fs.createReadStream(path.join(root, 'device-helper', 'mdm', 'macos-login-item.mobileconfig')).pipe(res);
  }
  // the signed Mac app, built and notarised on a Mac with device-helper/mac-app/build.sh
  if (url.pathname === '/device/IT-Support-Helper.zip' && req.method === 'GET') {
    const f = path.join(root, 'device-helper', 'dist', 'IT-Support-Helper.zip');
    if (!fs.existsSync(f)) return send(404, { error: 'No signed Mac app built yet' });
    res.writeHead(200, { 'content-type': 'application/zip', 'cache-control': 'no-store' });
    return fs.createReadStream(f).pipe(res);
  }
  // vit-drive, the remote control add-on (built by the Release workflow into device-helper/dist/drive/, or by
  // scripts/build-drive.sh): the installers fetch the one for their computer. Only these names are served.
  const drive = /^\/device\/drive\/(vit-drive-(?:windows-x64\.exe|windows-arm64\.exe))$/.exec(url.pathname);
  if (drive && req.method === 'GET') {
    const f = path.join(root, 'device-helper', 'dist', 'drive', drive[1]);
    if (!fs.existsSync(f)) return send(404, { error: 'This office has no remote control add-on for that computer yet' });
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
    return fs.createReadStream(f).pipe(res);
  }
  if (req.method !== 'POST') return send(405, { error: 'POST only' });
  let body = '';
  const limit = url.pathname === '/device/result' ? 12e6 : 64e3; // screenshots are bigger
  for await (const c of req) { body += c; if (body.length > limit) return send(413, { error: 'too big' }); }
  const j = /json/.test(req.headers['content-type'] || '') ? JSON.parse(body || '{}') : Object.fromEntries(new URLSearchParams(body));
  const d = devices();
  try {
    const out = {
      '/device/enrol': () => d.enrol(j),
      '/device/poll': () => d.poll(j.id, j.key, j),
      '/device/answer': () => d.answer(j.id, j.key, j),
      '/device/result': () => d.result(j.id, j.key, j),
    }[url.pathname];
    if (!out) return send(404, { error: 'Not found' });
    return send(200, out());
  } catch (e) {
    return send(e.code || 400, { error: e.message });
  }
}
