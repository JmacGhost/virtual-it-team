# Self-hosting the Virtual IT Team (AWS VM, any VM, or Docker)

The whole team runs on one small server: the 3D office, the ticket board, the chat and webhook
gateway, and the listener that wakes the agents. Nothing needs your laptop to be on.

```
 Internet ──HTTPS──> Caddy (80/443) ──login──> office + ticket board (4317)
                         │
                         └── /webhook/* (secret header) ──> chat + webhooks (4318) ──> agents (Claude Code)
```

- **Caddy** gets a free HTTPS certificate for your domain. The office asks for your login on its own sign-in page.
- Only `/webhook/*` is open without the login, so Slack, Teams, your SIEM or n8n can reach it. Every
  webhook call still needs your `WEBHOOK_SECRET` header.
- Ports 4317 and 4318 are never published to the internet.

## What you need

| Item | Notes |
|---|---|
| A VM | AWS EC2 `t3.medium` (2 vCPU, 4 GB) or bigger, Ubuntu 24.04. About $30/month. Any cloud or a box in the office works the same. |
| A domain name | e.g. `itteam.yourcompany.com`, with an A record pointing at the VM's Elastic IP. |
| Claude access | An Anthropic API key, **or** Amazon Bedrock (no key: the VM's IAM role is used). |
| Your keys | The same `.env` you use on your Mac. `npm run connect` fills it in. |

## Option A: Docker (recommended)

### 1. Create the VM (AWS console)

1. EC2 → Launch instance → Ubuntu 24.04, `t3.medium`, 30 GB disk.
2. Security group, inbound: **443** and **80** from anywhere (80 is only used for the certificate),
   **22** from your own IP only. Better still: no port 22 at all and use **Session Manager**.
3. Allocate an **Elastic IP** and attach it, then point your domain's A record at it.
4. Bedrock only: attach an IAM role with `bedrock:InvokeModel*` on the Claude models, and enable those
   models in the Bedrock console for your region.

### 2. Install Docker and copy the project

```bash
sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2 unzip
sudo usermod -aG docker $USER && newgrp docker
unzip virtual-it-team-*.zip && cd virtual-it-team-*/
cp .env.example .env && chmod 600 .env       # or copy your own .env across with scp
```

### 3. Settings

Edit `.env` (or run `docker compose run --rm vit npm run connect` after step 4 for the guided version):

```bash
VIT_DOMAIN=itteam.yourcompany.com
ANTHROPIC_API_KEY=sk-ant-...           # or: CLAUDE_CODE_USE_BEDROCK=1 and AWS_REGION=us-east-1
WEBHOOK_SECRET=$(openssl rand -hex 24)
VIT_SEED_DEMO=false                    # true = start with the demo company
```

Set the office login (asks for a password and stores only its hash):

```bash
sh scripts/host-password.sh
```

### 4. Start it

```bash
docker compose up -d --build
docker compose logs -f vit             # watch it start
```

Open `https://itteam.yourcompany.com`, sign in, and the office is there. Tickets, chat and webhooks
work exactly as on your Mac.

### Everyday commands

| Task | Command |
|---|---|
| Add or change keys | `docker compose run --rm vit npm run connect`, then `docker compose restart vit` |
| Check connections | `docker compose run --rm vit npm run connect -- --status` |
| Add your own MCP server | `docker compose run --rm vit npm run connect -- --add` |
| Logs | `docker compose logs -f vit` |
| Update to a new version | unzip it over the folder (keep `.env`, `data/`, `config/`), then `docker compose up -d --build` |
| Stop | `docker compose down` (your data stays in `data/`) |

## Option B: plain VM without Docker (systemd)

```bash
sudo apt-get install -y nodejs npm caddy git     # Node 22+: use NodeSource if the distro's is older
sudo npm install -g @anthropic-ai/claude-code
curl -LsSf https://astral.sh/uv/install.sh | sh  # only for Okta / CrowdStrike / Mist MCP servers
sudo useradd -m -s /bin/bash vit
sudo mkdir -p /opt/virtual-it-team && sudo unzip virtual-it-team-*.zip -d /tmp/vit \
  && sudo cp -R /tmp/vit/virtual-it-team-*/. /opt/virtual-it-team/ && sudo chown -R vit:vit /opt/virtual-it-team
cd /opt/virtual-it-team && sudo -u vit npm install --omit=dev && sudo -u vit cp .env.example .env
sudo -u vit npm run connect                       # keys, then set VIT_DOMAIN etc. as in step 3
sudo cp hosting/virtual-it-team.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now virtual-it-team
```

Caddy: copy `hosting/Caddyfile` to `/etc/caddy/Caddyfile` and add these lines to
`sudo systemctl edit caddy` under `[Service]`:

```
Environment=VIT_DOMAIN=itteam.yourcompany.com VIT_ADMIN_USER=admin VIT_ADMIN_PASSWORD_HASH=<hash from: sh scripts/host-password.sh>
Environment=VIT_OFFICE_UPSTREAM=127.0.0.1:4317 VIT_GATEWAY_UPSTREAM=127.0.0.1:4318
```

then `sudo systemctl restart caddy`.

## Security checklist

- The office and ticket board are behind the login. The webhook path needs the secret. Calls that come
  through the proxy are never treated as "local", so nothing skips those checks.
- `.env` is `chmod 600` and never goes in the image (`.dockerignore` leaves it out). For extra care,
  keep the keys in **AWS Secrets Manager** and write `.env` from it at boot.
- Agents stay **read-only** on endpoint, network and security tools, exactly as on your Mac. Account
  locks and SSO releases still need their `*_ALLOW_*` switches and the requester's approval.
- The office **⚙️ Settings** page changes roles, rules, MCP servers, access levels, guard rails and keys.
  It opens only with `VIT_SETTINGS=on` (behind the login) and, with `VIT_SETTINGS_USERS`, only for those
  logins. Keys are write-only, every save is backed up to `data/settings-backups/` and logged on a
  "Settings change log" change record. In Docker, mount `./claude-config` and `./CLAUDE.md` so role and
  rule edits survive a rebuild.
- **Sign-in with your identity provider** (⚙️ Settings > Sign-in): switch on Google, GitHub, Okta, Auth0,
  JumpCloud, Microsoft Entra or any OpenID Connect provider, several at once, plus Local accounts. Give
  each provider the redirect address the page shows (`https://<office>/auth/callback/<provider>`), map
  their groups to senior IT (office + Settings), IT (office) or User (the Ask IT portal at `/portal`),
  then set "Ask everyone to sign in" to On. The page won't save a setup that leaves no senior IT way in.
  With it on, Settings follows the signed-in role. The admin login from `scripts/host-password.sh` is always
  a senior IT account on the same sign-in page. Locked out: `VIT_OFFICE_LOGIN=off` in `.env` and restart. Setup is in `data/sso.json`;
  client secrets only in `.env` (`VIT_SSO_<PROVIDER>_CLIENT_SECRET`).
- No SSH from the internet: use Session Manager, or limit port 22 to your IP.
- Keep the VM patched: `sudo unattended-upgrades` is on by default on Ubuntu.

## Updating

Settings > **Update & restart** shows this server's version and the latest on GitHub (`VIT_UPDATE_REPO`, default `JmacGhost/virtual-it-team`: its latest release, or `package.json` on `VIT_UPDATE_BRANCH`, default `main`, when there are no releases). **Update** installs it in place and restarts the team. It never touches `.env`, `data/` or `.claude/`; only adds new files to `config/` and `kb/`; keeps `CLAUDE.md` and roles you changed in Settings; and copies every file it replaces to `data/update-backups/` first.

Docker: the update lives in the running container, so it survives restarts but not a rebuild or `docker compose down`. Pull the new code on the host (`git pull`) before you next rebuild.

## Sandboxes (test copies)

Like Shadow Manager, keep one live copy and test in sandboxes: separate copies that wipe themselves every 10 days
(`VIT_SANDBOX_DAYS`) and start again with the demo company, with simulated connections. Set one up with
`node deploy/sandbox/setup.mjs` in a new folder: see [deploy/sandbox/README.md](deploy/sandbox/README.md).
Changes go master (GitHub `main`) first; the Release workflow publishes each new version, and every copy installs it
from Settings > Update & restart.

## Backups

Everything that matters is in three places: `data/` (tickets, people, assets, chat), `config/` and
`.env`. Turn on **EBS snapshots** (Data Lifecycle Manager, daily, keep 14), or copy `data/` to S3 nightly:

```bash
aws s3 sync /home/ubuntu/virtual-it-team-*/data s3://your-backup-bucket/vit/data --delete
```

## If something looks wrong

| Log line | Meaning |
|---|---|
| `Not logged in · Please run /login` | Claude has no access yet. Set `ANTHROPIC_API_KEY` (or Bedrock) in `.env`, then `docker compose restart vit`. |
| `Ignoring 3 permissions.allow entries … not been trusted` | Harmless. The listener passes each agent's allowed tools itself, so nothing extra is needed. |
| Browser warns about the certificate | `VIT_DOMAIN` is still `localhost`, or the domain's DNS doesn't point at the server yet. |
| `401` on the webhook | The caller's `x-vit-secret` header (or `?key=`) doesn't match `WEBHOOK_SECRET`. |

## Other places it runs

The same `docker compose up -d --build` works on Azure, Google Cloud, DigitalOcean, Hetzner or a
server in your office. For Amazon ECS / Fargate, build the image from the `Dockerfile`, put `data/`
on EFS, and use an ALB in front instead of Caddy.
