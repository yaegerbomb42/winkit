# StickShot arena server (server-authoritative). Build from the repo root:
#   docker build -f server/Dockerfile -t ghcr.io/yaegerbomb42/stickshot-mp:latest .
# Node >= 22.18 runs the .ts sources directly (type stripping), so there is
# no build step and the image is just node + socket.io + three source files.
FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=3790 \
    HOST=0.0.0.0
WORKDIR /app

COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY shared/protocol.ts ./shared/protocol.ts
COPY server/index.ts server/sim.ts ./server/

USER node
EXPOSE 3790
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3790/healthz >/dev/null || exit 1

LABEL org.opencontainers.image.source="https://github.com/yaegerbomb42/stickshot" \
      org.opencontainers.image.description="StickShot open arena server (server-authoritative, bots fill)"

CMD ["node", "server/index.ts"]
