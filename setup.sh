#!/bin/sh
# One-command setup for the Virtual IT Team. Safe to run again.
set -e
cd "$(dirname "$0")"
echo "== Virtual IT Team setup =="

command -v node >/dev/null 2>&1 || { echo "Node.js 20 or newer is needed: https://nodejs.org"; exit 1; }
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 20 ] || { echo "Node.js 20 or newer is needed (you have $(node -v))."; exit 1; }
command -v claude >/dev/null 2>&1 || echo "Note: Claude Code isn't installed yet. Install it with: npm install -g @anthropic-ai/claude-code"

echo "-> Installing packages"
npm install --no-fund --no-audit

if [ ! -f .env ]; then cp .env.example .env; echo "-> Created .env from .env.example (fill in your connections later)"; fi

echo "-> Installing agents, skills, hooks and MCP servers for Claude Code"
sh scripts/install-claude-config.sh

echo "-> Setting up the demo virtual company (skips anything already there)"
node scripts/seed.mjs

echo "-> Running the tests"
npm test --silent

cat <<'MSG'

All set. Everything runs in simulation until you add your connections.

  1. Open the office:        npm run office      then visit http://127.0.0.1:4317
  2. Talk to the team:       set -a; . ./.env; set +a; claude
                             try: "new starter on Monday, Sam Patel in Sales"
  3. Hands-free mode:        npm run listen      (agents pick up new tickets and HR changes)
  4. Connect real systems:   npm run connect     (asks for each role's keys; the list is in CONNECTIONS-BY-ROLE.md)
MSG
