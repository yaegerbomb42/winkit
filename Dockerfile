# Works on arm64 (Oracle Ampere, Apple silicon) and amd64.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci
COPY . .
ARG WINKIT_RELEASE
# 1 puts the small Farwake survival button in the menu
ARG VITE_FARWAKE
RUN VITE_WINKIT_RELEASE="$WINKIT_RELEASE" VITE_FARWAKE="$VITE_FARWAKE" npm run build

FROM node:22-slim
WORKDIR /app
ARG WINKIT_RELEASE
ENV WINKIT_RELEASE=$WINKIT_RELEASE
ENV NODE_ENV=production PORT=2567 STATIC_DIR=client/dist DATA_DIR=/app/data
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --omit=dev -w server && npm cache clean --force
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/client/dist client/dist
# Season progress and play counts; docker-compose.yml keeps this folder between updates
RUN mkdir -p /app/data && chown node:node /app/data
VOLUME /app/data
USER node
EXPOSE 2567
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server/dist/index.js"]
