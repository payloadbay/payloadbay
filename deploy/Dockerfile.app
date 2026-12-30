# syntax=docker/dockerfile:1
FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS base
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --chown=node:node LICENSE /usr/share/licenses/payloadbay/LICENSE
COPY --chown=node:node packages/domain/src/ee/LICENSE /usr/share/licenses/payloadbay/LICENSE.ee
USER node
EXPOSE 3000
# Test the already verified local standalone build without forwarding local CLI credentials.
FROM base AS smoke
COPY --chown=node:node apps/web/.next/standalone/ ./
CMD ["node", "apps/web/server.js"]
# Clean source build uses public dependencies; no installer credential is required.
FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
COPY --from=oven/bun:1.3.14@sha256:e10577f0db68676a7024391c6e5cb4b879ebd17188ab750cf10024a6d700e5c4 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY . .
RUN --mount=type=cache,id=payloadbay-bun-public-1.3.14,target=/root/.bun/install/cache,sharing=locked \
    bun install --frozen-lockfile
# Disposable previews only: accepts licenses signed with the public development key.
ARG PAYLOADBAY_DEVELOPMENT_LICENSES=false
RUN PAYLOADBAY_DEVELOPMENT_LICENSES="$PAYLOADBAY_DEVELOPMENT_LICENSES" bun run web:build
# Disposable PR schema initialization uses source push, not release migrations.
FROM build AS preview-schema
ENV NODE_ENV=development
CMD ["node", "--import", "tsx", "scripts/database/push.ts"]
FROM base AS app
COPY --from=build --chown=node:node /app/apps/web/.next/standalone/ ./
CMD ["node", "apps/web/server.js"]
