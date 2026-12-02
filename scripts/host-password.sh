#!/bin/sh
# Sets the login for the hosted office: asks for a password, hashes it with Caddy, saves the hash in .env.
set -e
cd "$(dirname "$0")/.."
printf 'Username for the office login [admin]: '; read -r U; U=${U:-admin}
stty -echo 2>/dev/null; printf 'Password (at least 12 characters): '; read -r P; stty echo 2>/dev/null; echo
[ ${#P} -ge 12 ] || { echo "Too short."; exit 1; }
if command -v caddy >/dev/null 2>&1; then H=$(caddy hash-password --plaintext "$P")
else H=$(docker run --rm caddy:2 caddy hash-password --plaintext "$P"); fi
[ -f .env ] || cp .env.example .env
node -e "import('./scripts/connect.mjs').then(({updateEnv})=>{const fs=require('fs');fs.writeFileSync('.env',updateEnv(fs.readFileSync('.env','utf8'),{VIT_ADMIN_USER:process.argv[1],VIT_ADMIN_PASSWORD_HASH:process.argv[2]}),{mode:0o600});console.log('Saved the login in .env. Restart Caddy: docker compose up -d')})" "$U" "$H"
