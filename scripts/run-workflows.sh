#!/bin/sh
# One pass of the people workflows: picks up new starters and leavers from HR and moves every open
# onboarding/offboarding forward. Schedule it (every 15 min with cron/launchd) to make it automatic.
cd "$(dirname "$0")/.."
exec claude -p "Run the onboarding and offboarding workflows now, following the onboarding-workflow skill. Hand steps that run at the same time to their agents together. Finish with a short report." \
  --agent onboarding-coordinator \
  --allowedTools "mcp__servicedesk" "mcp__integrations" "Agent" "Read"
