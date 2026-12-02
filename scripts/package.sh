#!/bin/sh
# Builds a clean, shareable copy of the project: dist/virtual-it-team-<version>/ and a .zip of it.
# Leaves out your secrets (.env), your data (data/), installed packages and local Claude settings.
set -e
cd "$(dirname "$0")/.."
VERSION=$(node -p 'require("./package.json").version')
NAME="virtual-it-team-$VERSION"
OUT="dist/$NAME"
rm -rf "$OUT" "dist/$NAME.zip"
mkdir -p "$OUT"
for item in CLAUDE.md README.md SETUP-CONNECTIONS.md CONNECTIONS-BY-ROLE.md HOSTING.md Dockerfile .dockerignore docker-compose.yml hosting LICENSE package.json setup.sh .env.example .gitignore .agent-office.json \
            chat claude-config config data-examples hooks kb mcp office scripts tests; do
  [ -e "$item" ] && cp -R "$item" "$OUT/"
done
# never ship secrets, personal data or machine-specific files
find "$OUT" -name '.env' -delete -o -name '*.log' -delete -o -name '.DS_Store' -delete
rm -rf "$OUT/node_modules" "$OUT/data" "$OUT/.claude" "$OUT/.mcp.json" "$OUT/dist"
(cd dist && zip -qr "$NAME.zip" "$NAME")
echo "Built $OUT and dist/$NAME.zip ($(du -h "dist/$NAME.zip" | cut -f1))"
echo "Share the zip. The other person unzips it and runs: ./setup.sh"
