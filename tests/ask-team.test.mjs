import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askPrompt, ownRecord } from '../scripts/ask-team.mjs';

const people = {
  'maya.patel@contoso.com': { name: 'Maya Patel', work_email: 'maya.patel@contoso.com', personal_email: 'maya@personal.example', address: { city: 'London' }, job_title: 'Software Engineer', department: 'Engineering', manager_email: 'amir.hassan@contoso.com', country: 'GB', start_date: '2023-02-11', status: 'active' },
  'amir.hassan@contoso.com': { name: 'Amir Hassan', work_email: 'amir.hassan@contoso.com' },
};
const hr = { getPerson: (k) => { const p = people[String(k).toLowerCase()] || Object.values(people).find((x) => x.name.toLowerCase().startsWith(String(k).toLowerCase())); if (!p) throw new Error('no one'); return p; } };

test('staff get their own HR record and a plain answer, never internal files', () => {
  const me = ownRecord(hr, 'Maya.Patel@contoso.com');
  assert.equal(me.work_email, 'maya.patel@contoso.com');
  assert.equal(me.manager, 'Amir Hassan (amir.hassan@contoso.com)');
  assert.equal(me.personal_email, undefined, 'only work details, never their personal email or address');
  assert.equal(me.address, undefined);
  const p = askPrompt({ user: 'maya.patel@contoso.com', question: 'Can I get my email address please' }, { me });
  assert.match(p, /Never mention internal files/);
  assert.match(p, /"work_email":"maya.patel@contoso.com"/);
  assert.doesNotMatch(p, /Name the file the rule comes from/);
});

test('only the asker\'s own record, matched on their exact work email', () => {
  assert.equal(ownRecord(hr, 'Maya'), null, 'a name is not an email');
  assert.equal(ownRecord(hr, 'someone@contoso.com'), null);
});

test('senior IT get the rules and the files they come from', () => {
  const p = askPrompt({ user: 'senior.it@contoso.com', question: 'Who approves new apps?' }, { senior: true });
  assert.match(p, /Name the file the rule comes from/);
});
