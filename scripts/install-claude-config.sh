#!/bin/sh
# Copies the agents, skills, hooks settings and MCP config into place (see install-claude-config.mjs).
# (They ship in claude-config/ because Claude's remote tools can't write into .claude/ for you.)
set -e
cd "$(dirname "$0")/.."
node scripts/install-claude-config.mjs
