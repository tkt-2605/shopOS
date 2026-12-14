# The vendor portal in one container: the same TypeScript the tests run,
# started with tsx. Built from the repository root:
#
#   docker build -f deploy/portal/Dockerfile -t shopos-portal .
#
# or through compose.yml beside this file. The same image runs on WSL now and
# on a VPS later; only the env file and the volume move.

FROM node:22-bookworm-slim

# better-sqlite3 is compiled for this platform when no prebuilt binary is
# reachable; the toolchain goes first so a lockfile change does not reinstall it.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /shopos

# Every workspace's manifest, because the lockfile names them all and `npm ci`
# refuses a tree it cannot match. Only the portal, core and the root's tools
# (tsx, better-sqlite3) are installed.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json ./packages/core/
COPY packages/sync/package.json ./packages/sync/
COPY apps/portal/package.json ./apps/portal/
COPY apps/pos/package.json ./apps/pos/
COPY tools/virtual-till/package.json ./tools/virtual-till/
COPY tools/synthetic-shop/package.json ./tools/synthetic-shop/
RUN npm ci --workspace @shopos/portal --workspace @shopos/core --workspace @shopos/sync --include-workspace-root --no-audit --no-fund

COPY packages/core ./packages/core
COPY packages/sync ./packages/sync
COPY apps/portal ./apps/portal

# The database and the files sent to support live on the volume, never in the image.
ENV SHOPOS_PORTAL_DB=/data/portal.db \
    SHOPOS_PORTAL_FILES=/data/files \
    NODE_ENV=production
RUN mkdir -p /data && chown node:node /data
VOLUME /data

EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

USER node
CMD ["node_modules/.bin/tsx", "apps/portal/src/cli.ts", "serve", "--port", "8787", "--host", "0.0.0.0"]
