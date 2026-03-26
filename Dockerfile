# syntax=docker/dockerfile:1

# Multi-stage build for Railway:
# - build TypeScript with dev dependencies
# - run with production dependencies only

FROM node:20-bookworm-slim AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
COPY web-client ./web-client

RUN npm run build


FROM node:20-bookworm-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY appsignal.cjs ./appsignal.cjs
COPY --from=build /app/dist ./dist
COPY --from=build /app/web-client ./web-client

# /data is the recommended Railway volume mount path (set DATA_DIR=/data in Railway vars).
# /app/logs is optional for file logging if explicitly enabled.
RUN mkdir -p /data /app/logs

EXPOSE 3333

CMD ["node", "--enable-source-maps", "--require", "./appsignal.cjs", "dist/src/server.js"]
