# Winkit runner-only daemon image.
# Headless agent runs (shell/file/browser-via-proxy) with NO Docker desktop:
# no VM containers, no privileged socket. Bring your own API keys (vault).
FROM node:22-bookworm-slim

# Opt-in: docker CLI for the computer service executor. Only useful with
# the docker-compose.computer.yml override (socket mount + WINKIT_COMPUTER=on);
# default image stays socket-free.
ARG INSTALL_DOCKER_CLI=0
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates curl ripgrep \
  && if [ "$INSTALL_DOCKER_CLI" = "1" ]; then \
       apt-get install -y --no-install-recommends docker.io; \
     fi \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g @anthropic-ai/claude-code \
  && useradd --create-home --uid 10001 winkit \
  && mkdir -p /data && chown winkit:winkit /data

WORKDIR /opt/winkit
COPY public/winkit.mjs ./public/winkit.mjs
# public/winkit.mjs imports ../daemon/* (runs, computer, gateway, channels)
# and ../shared/*; daemon modules import ../../shared/* — all must be present.
COPY daemon ./daemon
COPY shared ./shared
COPY vm ./vm
# Stdio bridge from an agent run here to the desktop container's controller.
COPY deploy/computer/desk-mcp.cjs deploy/computer/desk-tools.json ./deploy/computer/
# Child isolation for hosts that mount the Docker socket (docker-compose.computer.yml).
COPY deploy/runner/isolate.mjs deploy/runner/as-agent.pl ./deploy/runner/
# Ops: workspace bundle export from inside the runner (see selfhost README).
COPY scripts/workspace-bundle.mjs ./scripts/workspace-bundle.mjs

ENV WINKIT_RUNNER=1 \
    WINKIT_HOST=0.0.0.0 \
    WINKIT_PORT=7777 \
    WINKIT_HOME=/data/.winkit \
    NODE_ENV=production

VOLUME ["/data"]
EXPOSE 7777
USER winkit
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD curl -fsS http://127.0.0.1:7777/health || exit 1

CMD ["node", "public/winkit.mjs", "--no-open"]
