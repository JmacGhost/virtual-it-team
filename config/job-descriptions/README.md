# Job descriptions

Each agent's role lives in two places:

- `claude-config/dot-claude/agents/<agent>.md`: what it does, step by step, and its hard rules.
- `claude-config/dot-claude/skills/<skill>/SKILL.md`: the know-how it uses.

To update a role from a real job description, save it here as `<agent>.md` (for example
`security-analyst.md`) and ask Claude in this folder:

> Update the security-analyst agent and its skill from config/job-descriptions/security-analyst.md.
> Keep the hard rules and the tools; add the responsibilities, standards and priorities from the job description.

Then run `npm run install-config` and restart the listener.

| Agent | Skill |
|---|---|
| security-analyst | security-alert-triage |
| security-engineer | security-engineering |
| head-of-security | threat-intelligence |
| endpoint-engineer | endpoint-support |
| network-engineer | network-wifi |
| help-desk-access-manager | sso-app-setup |
| incident-manager | major-incident |
| people-tech | hr-idp-sync |
