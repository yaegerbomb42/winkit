# Farwake's page and region server. A container of its own: see docker-compose.yml in the root.
# Works on arm64 (Oracle Ampere, Apple silicon) and amd64.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=2568 STATIC_DIR=site FARWAKE_DATA=/data/alder.sqlite
COPY --from=build /app/dist/site site
COPY --from=build /app/dist/server.mjs server.mjs
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 2568
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/farwake/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--no-warnings", "server.mjs"]
