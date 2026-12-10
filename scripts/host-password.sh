#!/bin/sh
# Sets the login for the hosted office's sign-in page: asks for a password, saves only its hash in .env.
set -e
cd "$(dirname "$0")/.."
printf 'Username for the office login [admin]: '; read -r U; U=${U:-admin}
stty -echo 2>/dev/null; printf 'Password (at least 12 characters): '; read -r P; stty echo 2>/dev/null; echo
[ ${#P} -ge 12 ] || { echo "Too short."; exit 1; }
H=$(node -e "import('./office/auth.mjs').then(({hashPassword})=>console.log(hashPassword(process.argv[1])))" "$P")
[ -f .env ] || cp .env.example .env
node -e "import('./scripts/connect.mjs').then(({updateEnv})=>{const fs=require('fs');fs.writeFileSync('.env',updateEnv(fs.readFileSync('.env','utf8'),{VIT_ADMIN_USER:process.argv[1],VIT_ADMIN_PASSWORD_HASH:process.argv[2]}),{mode:0o600});console.log('Saved the login in .env. Restart the office: docker compose up -d')})" "$U" "$H"
