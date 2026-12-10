// Who is on the team: the standard roles, plus the company's own (Settings > Roles: an agent file with "custom: true").
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const STANDARD = ['help-desk-triage', 'help-desk-lead', 'help-desk-tech', 'help-desk-access-manager', 'onboarding-coordinator', 'it-asset-manager', 'people-tech',
  'endpoint-engineer', 'network-engineer', 'security-analyst', 'security-engineer', 'head-of-security', 'incident-manager'];

export function customAgents(dir = process.env.VIT_AGENTS_DIR || path.join(root, 'claude-config/dot-claude/agents')) {
  try {
    return fs.readdirSync(dir).filter((f) => /^[a-z][a-z0-9-]*\.md$/.test(f) && !STANDARD.includes(f.slice(0, -3)))
      .filter((f) => /^custom:\s*true\s*$/m.test(fs.readFileSync(path.join(dir, f), 'utf8').split('\n---')[0])).map((f) => f.slice(0, -3));
  } catch { return []; }
}
