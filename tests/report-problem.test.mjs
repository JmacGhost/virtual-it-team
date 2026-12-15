import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createReporter, redact, reportTarget } from '../office/report.mjs';

// a stand-in for the developer's log receiver: records what arrives
function receiver(token) {
  const got = [];
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end('{"error":"unauthorised"}');
      got.push(JSON.parse(b));
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ticket":"20261215-000000-abc123"}');
    });
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ got, url: `http://127.0.0.1:${srv.address().port}/upload`, close: () => srv.close() })));
}

test('keys, tokens and passwords are taken out of the logs', () => {
  const out = redact([
    'ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz',
    'GET /auth/callback?code=abc123&state=x',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
    '{"password":"hunter22"}',
    'ghp_0123456789abcdefghijABCDEFGHIJ012345 and 4f3c2b1a0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b',
    'ticket VIT-104 moved to in_progress',
  ].join('\n'));
  for (const secret of ['sk-ant-api03', 'abc123', 'eyJhbGciOiJIUzI1NiJ9', 'hunter22', 'ghp_0123', '4f3c2b1a0e9d'])
    assert.ok(!out.includes(secret), `${secret} should be redacted:\n${out}`);
  assert.ok(out.includes('ticket VIT-104 moved to in_progress'), 'ordinary lines are kept');
});

test('reports go to the developer by default, an install can point them elsewhere, and off turns them off', () => {
  const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-key-'));
  const keyFile = path.join(keyDir, 'report-key.json');
  assert.equal(reportTarget({}, keyFile).url, '', 'no packaged key: nothing is sent');
  fs.writeFileSync(keyFile, JSON.stringify({ token: 'k'.repeat(64) }));
  assert.match(reportTarget({}, keyFile).url, /^https:\/\/logs\.shadowmanagerai\.com\/upload$/);
  assert.equal(reportTarget({ VIT_DEV_REPORT_URL: 'off' }).url, '');
  assert.equal(reportTarget({ VIT_DEV_REPORT_URL: 'https://logs.example.com/upload' }, keyFile).url, 'https://logs.example.com/upload');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-report-'));
  const r = createReporter({ root, version: '9.9.9', env: { VIT_DEV_REPORT_URL: 'off' } });
  assert.equal(r.enabled(), false);
  return assert.rejects(r.send({ text: 'something broke' }), /switched off/);
});

test('a report reaches the receiver with the version, the words and redacted logs', async () => {
  const rx = await receiver('tok');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-report-'));
  fs.mkdirSync(path.join(root, 'data'));
  fs.writeFileSync(path.join(root, 'data', 'listen.log'), 'listener started\nOKTA_API_TOKEN=00abcdefghijklmnop\n');
  const r = createReporter({ root, version: '9.9.9', env: { VIT_DEV_REPORT_URL: rx.url, VIT_DEV_REPORT_TOKEN: 'tok' } });
  console.log('office: ticket listener connected; OPENAI_API_KEY=sk-proj-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz');
  try {
    assert.equal(r.enabled(), true);
    await assert.rejects(r.send({ text: 'no' }), /few words/);
    const res = await r.send({ text: 'The office page goes blank after Restart', page: 'restart' }, 'senior-it@example.com');
    assert.match(res.detail, /ticket 20261215-000000-abc123/);
    const [rep] = rx.got;
    assert.equal(rep.app_version, '9.9.9');
    assert.equal(rep.description, '[restart] The office page goes blank after Restart');
    assert.match(rep.logs, /ticket listener connected/);
    assert.match(rep.logs, /listener started/);
    assert.ok(!rep.logs.includes('sk-proj-zzz') && !rep.logs.includes('00abcdefghijklmnop'), 'secrets never leave the server');
    await r.send({ text: 'Second one, without logs', includeLogs: false });
    assert.equal(rx.got[1].logs, '');
  } finally { rx.close(); }
});
