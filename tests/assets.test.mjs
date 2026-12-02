import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHr, createFirstbase } from '../mcp/integrations/lib.mjs';
import { createAssets } from '../mcp/integrations/assets.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function setup(env = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vit-ast-'));
  for (const rel of ['hr/people.json', 'mock/firstbase.json', 'assets.json']) {
    fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
    fs.copyFileSync(path.join(root, 'data-examples', rel), path.join(d, rel));
  }
  const hr = createHr({ env, dataDir: d });
  return createAssets({ env, dataDir: d, hr, firstbase: createFirstbase({ env, dataDir: d, configDir: path.join(root, 'config') }) });
}

test('asset review finds refresh-due, missing details and spares', () => {
  const a = setup();
  const r = a.review();
  assert.deepEqual(r.refresh_due.map((x) => x.id), ['AST-0003']);
  assert.deepEqual(r.missing_details.map((x) => x.id), ['AST-0005']);
  assert.deepEqual(r.spares.map((x) => x.id), ['AST-0006']);
  assert.equal(a.list({ person: 'Jordan Blake' }).length, 2);
});

test('broken screen: replacement ordered in simulation; refresh only at 3+ years', async () => {
  const a = setup();
  const r = await a.requestReplacement({ asset_id: 'AST-0001', reason: 'broken', ticket_id: 'HD-1' });
  assert.equal(r.simulated, true);
  assert.equal(r.asset.status, 'replacement_ordered');
  await assert.rejects(a.requestReplacement({ asset_id: 'AST-0004', reason: 'refresh' }), /refresh starts at 3 years/);
  assert.equal((await a.requestReplacement({ asset_id: 'AST-0003', reason: 'refresh' })).simulated, true);
  await assert.rejects(a.requestReplacement({ asset_id: 'AST-0006', reason: 'broken' }), /isn't assigned/);
});

test('live Firstbase: replacements wait for a human; register edits are limited', async () => {
  const a = setup({ FIRSTBASE_API_KEY: 'k' });
  const r = await a.requestReplacement({ asset_id: 'AST-0001', reason: 'broken' });
  assert.equal(r.needs_human, true);
  assert.throws(() => a.update({ asset_id: 'AST-0006', changes: { id: 'X' } }), /can't be changed/);
  assert.equal(a.update({ asset_id: 'AST-0006', changes: { assigned_to: 'Jordan Blake' } }).assigned_to, 'jordan.blake@contoso.com');
});
