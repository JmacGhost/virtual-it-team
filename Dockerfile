# Virtual IT Team in one container: the 3D office (4317), the chat + webhook gateway (4318) and the listener
# that starts the agents. Put Caddy (docker-compose.yml) in front for HTTPS and a login.
FROM node:22-bookworm-slim

# git and curl for agents' tools; uv/uvx for vendors' Python MCP servers (Okta, CrowdStrike, Mist)
RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates tini \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /uvx /usr/local/bin/
RUN npm install -g @anthropic-ai/claude-code --no-fund --no-audit

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-fund --no-audit
COPY . .
RUN rm -rf data .env .claude .mcp.json dist && mkdir -p data && chown -R node:node /app

USER node
ENV NODE_ENV=production \
    OFFICE_HOST=0.0.0.0 \
    CHAT_HOST=0.0.0.0 \
    OFFICE_URL=http://localhost:4317
EXPOSE 4317 4318
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD curl -fsS http://localhost:4317/ >/dev/null || exit 1
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sh", "scripts/start-all.sh"]
