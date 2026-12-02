#!/bin/sh
# Starts everything a hosted Virtual IT Team needs, in one go: the 3D office, then the listener
# (which also runs the chat + webhook gateway). Used by the Docker image and the systemd service.
set -e
cd "$(dirname "$0")/.."

# load .env when it isn't already in the environment (systemd / plain VM)
if [ -f .env ] && [ -z "$VIT_ENV_LOADED" ]; then set -a; . ./.env; set +a; export VIT_ENV_LOADED=1; fi

if [ -z "$ANTHROPIC_API_KEY" ] && [ "$CLAUDE_CODE_USE_BEDROCK" != "1" ] && [ "$CLAUDE_CODE_USE_VERTEX" != "1" ]; then
  echo "Note: no ANTHROPIC_API_KEY and Bedrock is off. The office runs, but agents can't start until Claude can sign in (see HOSTING.md)."
fi

mkdir -p data
node scripts/install-claude-config.mjs
[ "${VIT_SEED_DEMO:-true}" = "false" ] || node scripts/seed.mjs

node office/server.mjs &
OFFICE=$!
node scripts/ticket-listener.mjs &
LISTEN=$!
trap 'kill $OFFICE $LISTEN 2>/dev/null; exit 0' INT TERM
# if either stops, stop both so Docker / systemd restarts the lot
while kill -0 $OFFICE 2>/dev/null && kill -0 $LISTEN 2>/dev/null; do sleep 5; done
echo "A process stopped; exiting so it can be restarted."
kill $OFFICE $LISTEN 2>/dev/null || true
exit 1
