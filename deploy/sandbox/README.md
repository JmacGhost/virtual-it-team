# Virtual IT Team sandbox

A separate test copy of Virtual IT Team that **wipes itself every 10 days** and starts fresh with the demo company,
the same way the Shadow Manager sandboxes work. Use it to try changes, new releases and demos without touching the
live team.

- **Wiped every 10 days:** tickets, chat, the office feed, AI cost, remote-support devices, Jira copy links, the
  listener's memory, and the simulated HR, systems and assets (seeded again).
- **Kept:** sign-ins, Settings (`.env`, `config/`), the setup wizard's progress, update backups and the knowledge base.
- **Simulated connections:** the new `.env` has no Microsoft, Okta, Jira, Slack or Confluence keys, and Jira copy and
  Jira intake are off. Only add test keys here, never the live ones.
- **Only on your tailnet** by default: `https://<folder-name>.<your-tailnet>.ts.net`, with no LAN port. Run setup with
  `--funnel` to open that address to the internet through Tailscale Funnel; the office's sign-in (2FA for senior IT)
  still guards everything, and `/webhook/` calls still need the webhook secret.

The office shows a **Sandbox** chip with the next fresh start. Senior IT can wipe it at once from Settings with
**Reset now**. Change the interval with `VIT_SANDBOX_DAYS` in `.env`.

## Set one up

1. Copy the master code into a new folder named after the sandbox, for example on the NAS:
   `git clone https://github.com/JmacGhost/virtual-it-team.git /Volumes/docker/vit-sandbox`
   Several can run side by side (`vit-sandbox`, `vit-sandbox-2`, ...): each takes its name from its folder.
2. In that folder run `node deploy/sandbox/setup.mjs` (add `--funnel` to reach it without Tailscale). It writes `docker-compose.yaml` and `tailscale/serve.json`,
   makes `.env` with random secrets (never printed) and asks for the admin password (only its hash is kept).
3. Paste a Tailscale auth key into `TS_AUTHKEY` in `docker-compose.yaml`. A reusable key that hasn't expired can be
   used for several sandboxes; a one-off key works once.
4. So the agents can work, add `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `ANTHROPIC_API_KEY` to `.env`.
   Agents in a sandbox use real Claude tokens, so they cost the same as live.
5. Create the Docker project from the folder (UGOS: Docker > Project > Create) and open the address above.

## Updates

The whole folder is mounted into the container, so **Settings > Update & restart** installs the latest release into
the folder and it stays after restarts. To test a branch before it is released, `git checkout <branch>` in the folder
and restart the project.
