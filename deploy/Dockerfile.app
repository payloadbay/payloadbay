# syntax=docker/dockerfile:1
FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS base
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --chown=node:node LICENSE /usr/share/licenses/payloadbay/LICENSE
USER node
EXPOSE 3000
# Test the already verified local standalone build without forwarding local CLI credentials.
FROM base AS smoke
COPY --chown=node:node apps/web/.next/standalone/ ./
CMD ["node", "apps/web/server.js"]
# Clean source build uses public dependencies; no installer credential is required.
FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
COPY --from=oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY . .
RUN --mount=type=cache,id=payloadbay-bun-public-1.4.5,target=/root/.bun/install/cache,sharing=locked \
    bun install --frozen-lockfile
RUN bun run web:build
# Disposable PR schema initialization uses source push, not release migrations.
FROM build AS preview-schema
ENV NODE_ENV=development
CMD ["node", "--import", "tsx", "scripts/database/push.ts"]
FROM base AS app
COPY --from=build --chown=node:node /app/apps/web/.next/standalone/ ./
CMD ["node", "apps/web/server.js"]
