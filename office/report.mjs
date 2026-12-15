// Report a problem: senior IT can send a bug report to the Virtual IT developer, with the recent logs,
// so problems on a customer's install reach the people who can fix them. Nothing is sent until a receiver
// is set here or by VIT_DEV_REPORT_URL (VIT_DEV_REPORT_URL=off stops it). Keys and tokens are taken out first.
import fs from 'node:fs';
import path from 'node:path';

const URL_DEFAULT = 'https://logs.shadowmanagerai.com/upload'; // the developer's log receiver on the NAS, through Cloudflare
const TOKEN_DEFAULT = 'aadf63b5ee46730a7b55bcb06af2d30f53eeed419890345237905202b55e8f12'; // upload-only: it can't read, change or delete anything
const KEEP = 400;         // lines of the office's own output kept in memory

export function reportTarget(env = process.env) {
  const url = String(env.VIT_DEV_REPORT_URL ?? URL_DEFAULT).trim();
  return { url: /^(off|0|false|no)$/i.test(url) ? '' : url, token: String(env.VIT_DEV_REPORT_TOKEN ?? TOKEN_DEFAULT).trim() };
}

// keys, tokens, passwords and long secret-looking strings become [redacted]
export function redact(text) {
  return String(text)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted]')
    .replace(/\b(sk-ant-|sk-|ghp_|gho_|github_pat_|xox[abpr]-|AKIA|ASIA|AIza)[A-Za-z0-9_-]{10,}/g, '[redacted]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]')
    .replace(/((?:token|key|secret|password|passwd|code|sig|signature|auth|cookie)["']?\s*[=:]\s*["']?)[^\s"'&,;}]+/gi, '$1[redacted]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[redacted]');
}

export function createReporter({ root, version, env = process.env }) {
  const lines = [];
  let part = '';
  // keep a copy of what the office prints; it still goes to the terminal or Docker log as before
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    stream.write = (chunk, ...rest) => {
      try {
        const done = (part + String(chunk)).split('\n');
        part = done.pop();
        lines.push(...done);
        if (lines.length > KEEP) lines.splice(0, lines.length - KEEP);
      } catch { /* never let logging break the office */ }
      return write(chunk, ...rest);
    };
  }
  // the listener's log, when it writes one (after a Restart from Settings)
  const fileTail = (f, n = 200) => {
    try {
      const p = path.join(root, 'data', f);
      const st = fs.statSync(p);
      const fd = fs.openSync(p, 'r');
      const len = Math.min(st.size, 64e3);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, st.size - len);
      fs.closeSync(fd);
      return buf.toString('utf8').split('\n').slice(-n).join('\n');
    } catch { return ''; }
  };
  return {
    enabled: () => Boolean(reportTarget(env).url),
    logs() {
      const office = [...lines, part].filter(Boolean).join('\n');
      const listen = fileTail('listen.log');
      return redact(`--- office ---\n${office}` + (listen ? `\n--- listener ---\n${listen}` : ''));
    },
    async send({ text, page, includeLogs = true }, by) {
      const { url, token } = reportTarget(env);
      if (!url) throw new Error('Problem reports are switched off on this server');
      const words = String(text || '').trim().slice(0, 4000);
      if (words.length < 5) throw new Error('Say what happened in a few words');
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'user-agent': `VirtualIT/${version}` },
        body: JSON.stringify({
          app: 'Virtual IT', app_version: version, device: `${process.platform} node ${process.version}`,
          description: `[${String(page || 'settings').replace(/[^\w/#.-]/g, '').slice(0, 80)}] ${words}`,
          reporter: by || '',
          logs: includeLogs ? this.logs() : '',
        }),
        signal: AbortSignal.timeout(10000),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`The developer's receiver said ${r.status}${j.error ? `: ${j.error}` : ''}`);
      return { ok: true, detail: `report sent to the developer${j.ticket ? `, ticket ${j.ticket}` : ''}` };
    },
  };
}
