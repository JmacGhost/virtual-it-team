import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentAccess, toolsForLevel, grants, setAccess, table } from '../scripts/access-levels.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jira = () => ({ enabled: true, access: { 'help-desk-lead': 'lead', 'help-desk-tech': 'editor', 'security-engineer': 'viewer' },
  tools: { viewer: ['getJiraIssue', 'searchJiraIssuesUsingJql'], editor: ['addCommentToJiraIssue', 'transitionJiraIssue'], lead: ['createJiraIssue'] } });

test('levels add up: viewer reads, editor also updates, lead gets everything', () => {
  const s = jira();
  assert.deepEqual(toolsForLevel(s, 'viewer'), ['getJiraIssue', 'searchJiraIssuesUsingJql']);
  assert.deepEqual(toolsForLevel(s, 'editor'), ['getJiraIssue', 'searchJiraIssuesUsingJql', 'addCommentToJiraIssue', 'transitionJiraIssue']);
  assert.ok(toolsForLevel(s, 'lead').includes('createJiraIssue'));
  assert.ok(!toolsForLevel(s, 'editor').includes('createJiraIssue'));
  assert.deepEqual(toolsForLevel({ ...s, tools: { ...s.tools, lead: '*' } }, 'lead'), ['*']);
  assert.deepEqual(toolsForLevel(s, 'owner'), []);
});

test('each agent gets only its own tools, and agents not listed get none', () => {
  const g = grants({ jira: jira(), off: { ...jira(), enabled: false } });
  assert.ok(g['help-desk-lead'].includes('mcp__jira__createJiraIssue'));
  assert.ok(g['help-desk-tech'].includes('mcp__jira__transitionJiraIssue') && !g['help-desk-tech'].includes('mcp__jira__createJiraIssue'));
  assert.deepEqual(g['security-engineer'], ['mcp__jira__getJiraIssue', 'mcp__jira__searchJiraIssuesUsingJql']);
  assert.equal(g['network-engineer'], undefined);
  assert.ok(!Object.values(g).flat().some((t) => t.startsWith('mcp__off__')));
});

test('old agents + allow servers still work, as viewers', () => {
  const s = { enabled: true, agents: ['network-engineer'], allow: ['list_sites'] };
  assert.deepEqual(agentAccess(s), { 'network-engineer': 'viewer' });
  assert.deepEqual(grants({ meraki: s })['network-engineer'], ['mcp__meraki__list_sites']);
  assert.deepEqual(grants({ okta: { enabled: true, agents: ['help-desk-tech'], allow: '*' } })['help-desk-tech'], ['mcp__okta__*']);
});

test('npm run access -- set changes a level and moves old servers over to levels', () => {
  const extras = { servers: { jira: jira(), meraki: { enabled: true, agents: ['network-engineer'], allow: ['list_sites'] } } };
  const agents = ['help-desk-lead', 'help-desk-tech', 'security-engineer', 'network-engineer'];
  assert.match(setAccess(extras, 'jira', 'help-desk-tech', 'viewer', agents), /now viewer/);
  assert.equal(extras.servers.jira.access['help-desk-tech'], 'viewer');
  setAccess(extras, 'jira', 'security-engineer', 'none', agents);
  assert.ok(!('security-engineer' in extras.servers.jira.access));
  assert.match(setAccess(extras, 'meraki', 'network-engineer', 'editor', agents), /no extra tools are listed for that level/);
  assert.deepEqual(extras.servers.meraki, { enabled: true, access: { 'network-engineer': 'editor' }, tools: { viewer: ['list_sites'], editor: [], lead: [] } });
  assert.throws(() => setAccess(extras, 'nope', 'help-desk-tech', 'viewer', agents), /No MCP server/);
  assert.throws(() => setAccess(extras, 'jira', 'nobody', 'viewer', agents), /No agent/);
  assert.throws(() => setAccess(extras, 'jira', 'help-desk-tech', 'admin', agents), /Level must be/);
  assert.match(table(extras.servers, agents), /help-desk-lead\s+Lead/);
});

test('a retired role\'s access goes to the agent that took over its work', () => {
  const s = { access: { 'security-analyst': 'editor', 'head-of-security': 'viewer', 'security-engineer': 'viewer' }, tools: { viewer: ['a'], editor: ['b'] } };
  assert.deepEqual(agentAccess(s), { 'security-engineer': 'editor' });
  assert.deepEqual(agentAccess({ agents: ['head-of-security'], allow: ['a'] }), { 'security-engineer': 'viewer' });
});
