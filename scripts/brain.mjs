#!/usr/bin/env node
// The team brain: review what the agents have learned, and promote good lessons into a skill.
//   npm run brain                      list lessons (most used first)
//   npm run brain -- show <id>         read one
//   npm run brain -- promote <id> [--skill <name>] [--by <your name>]
//   npm run brain -- retire <id> --why "<reason>" [--by <your name>]   out of date: kept, but agents no longer see it
// Promoting appends the lesson to the skill's "Learned on the job" section in claude-config
// (and the installed .claude copy), so every agent with that skill uses it from then on.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export function brainPaths(env = process.env) {
  const kbDir = env.SERVICEDESK_KB_DIR || path.join(root, 'kb');
  return { brainDir: path.join(kbDir, 'brain'), skillDirs: (env.VIT_SKILL_DIRS || `${path.join(root, 'claude-config/dot-claude/skills')}${path.delimiter}${path.join(root, '.claude/skills')}`).split(path.delimiter) };
}
const fm = (text, k) => (text.match(new RegExp(`^${k}:\\s*(.*)$`, 'm')) || [, ''])[1].trim();
export function listLessons(env) {
  const { brainDir } = brainPaths(env);
  if (!fs.existsSync(brainDir)) return [];
  return fs.readdirSync(brainDir).filter((f) => f.endsWith('.md')).map((f) => {
    const text = fs.readFileSync(path.join(brainDir, f), 'utf8');
    return { id: f.replace(/\.md$/, ''), title: fm(text, 'title'), skill: fm(text, 'skill'), status: fm(text, 'status') || 'learned', uses: Number(fm(text, 'uses') || 1), by: fm(text, 'learned_by'), body: text.replace(/^---[\s\S]*?---\s*/, '').split('\n## Seen on')[0].trim(), text };
  }).sort((a, b) => b.uses - a.uses);
}
export function promote(id, { skill, by = 'a person' } = {}, env) {
  const { brainDir, skillDirs } = brainPaths(env);
  const l = listLessons(env).find((x) => x.id === id);
  if (!l) throw new Error(`No lesson "${id}". Run npm run brain to list them.`);
  if (l.status === 'promoted') throw new Error(`"${id}" is already in a skill.`);
  const name = skill || l.skill;
  if (!name) throw new Error('Which skill? Add --skill <name>.');
  const files = skillDirs.map((d) => path.join(d, name, 'SKILL.md')).filter((f) => fs.existsSync(f));
  if (!files.length) throw new Error(`No skill "${name}".`);
  const today = new Date().toISOString().slice(0, 10);
  const entry = `\n### ${l.title}\n${l.body}\n_(learned by ${l.by || 'the team'}, seen ${l.uses}x, promoted ${today} by ${by})_\n`;
  for (const f of files) {
    let s = fs.readFileSync(f, 'utf8');
    if (s.includes(`### ${l.title}\n`)) continue;
    if (!/^## Learned on the job$/m.test(s)) s = `${s.trimEnd()}\n\n## Learned on the job\nLessons from real tickets, added by the team brain after a person reviewed them.\n`;
    fs.writeFileSync(f, `${s.trimEnd()}\n${entry}`);
  }
  const lf = path.join(brainDir, `${id}.md`);
  fs.writeFileSync(lf, fs.readFileSync(lf, 'utf8').replace(/^status:.*$/m, `status: promoted`).replace(/^skill:.*$/m, `skill: ${name}`));
  return { id, skill: name, files };
}
export function retire(id, { why, by = 'a person' } = {}, env) {
  if (!why) throw new Error('Say why it is out of date: --why "<reason>".');
  const f = path.join(brainPaths(env).brainDir, `${id}.md`);
  const l = listLessons(env).find((x) => x.id === id);
  if (!l) throw new Error(`No lesson "${id}". Run npm run brain to list them.`);
  if (l.status === 'promoted') throw new Error(`"${id}" is in the ${l.skill} skill. Edit the skill (Settings, Roles) instead.`);
  if (l.status === 'retired') return { id, already: true };
  fs.writeFileSync(f, `${l.text.replace(/^status:.*$/m, 'status: retired').trimEnd()}\n\n- ${new Date().toISOString().slice(0, 10)} retired by ${by}: ${why.replace(/\n+/g, ' ')}\n`);
  return { id };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, id, ...rest] = process.argv.slice(2);
  const opt = (k) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : undefined; };
  try {
    if (!cmd || cmd === 'list') {
      const ls = listLessons();
      if (!ls.length) console.log('The team brain is empty so far. Agents add lessons as they close tickets.');
      for (const l of ls) console.log(`${l.status === 'promoted' ? '✓' : l.status === 'retired' ? '✗ (retired)' : '•'} ${l.id}  (${l.uses}x, ${l.skill || 'no skill'}, by ${l.by})\n    ${l.title}`);
    } else if (cmd === 'show') {
      const l = listLessons().find((x) => x.id === id);
      console.log(l ? l.text : `No lesson "${id}"`);
    } else if (cmd === 'promote') {
      const r = promote(id, { skill: opt('skill'), by: opt('by') });
      console.log(`Added "${r.id}" to the ${r.skill} skill:\n  ${r.files.join('\n  ')}`);
    } else if (cmd === 'retire') {
      console.log(`${retire(id, { why: opt('why'), by: opt('by') }).already ? 'Already retired' : 'Retired'}: ${id}. It's kept, but agents no longer see it.`);
    } else console.log('Usage: npm run brain [-- list | show <id> | promote <id> [--skill <name>] [--by <name>] | retire <id> --why "<reason>"]');
  } catch (e) { console.error(e.message); process.exit(1); }
}
