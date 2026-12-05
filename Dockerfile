# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Multi-stage build.
#
# Both npm workspaces are installed from the ROOT lockfile, which is the only
# lockfile in the repo. Every install stage must therefore receive the root
# manifests plus BOTH workspace manifests: npm validates the whole workspace
# tree against the lockfile even when installing a single workspace.
#
# The /app layout (with a server/ subdirectory) is kept identical across all
# stages, because `npm ci --workspace server` creates a relative symlink
# node_modules/gift-list-server -> ../server that must keep resolving.
# ---------------------------------------------------------------------------

# --- Stage 1: production server dependencies -------------------------------
FROM node:22-alpine AS server-deps
WORKDIR /app

# better-sqlite3 has to build/verify a native addon. This toolchain exists only
# in this builder stage and never reaches the production image.
RUN apk add --no-cache python3 make g++ sqlite-dev

COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/

# --omit=dev: no vite/react/workbox in the runtime image. Install scripts are
# deliberately NOT skipped, so the native addon is built here.
RUN npm ci --omit=dev --workspace server

# --- Stage 2: build the web frontend ---------------------------------------
FROM node:22-alpine AS web-builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/

# Dev dependencies are required here (vite, @vitejs/plugin-react, vite-plugin-pwa).
RUN npm ci --workspace web

COPY web/ ./web/
RUN npm run build --workspace web

# --- Stage 3: production ----------------------------------------------------
FROM node:22-alpine

# Must be set before the app starts: config.js only enables the production
# secret guards when NODE_ENV=production, and without it the server would
# silently fall back to the insecure development JWT secret.
ENV NODE_ENV=production

WORKDIR /app

# Native addons were compiled against this exact base image, so copying the
# built tree is safe (no recompilation, no toolchain in the final image).
COPY --from=server-deps /app/node_modules ./node_modules

COPY server/ ./server/

# The frontend bundle is served from /app/public (WEB_DIST below).
COPY --from=web-builder /app/web/dist ./public

# Only the data directory is writable by the app. The application code stays
# root-owned and read-only, so a compromised process cannot rewrite itself.
# (The ./data volume is bind-mounted over this at runtime.)
RUN mkdir -p /app/data && chown node:node /app/data

USER node

ENV PORT=8585 \
    DATA_DIR=/app/data \
    WEB_DIST=/app/public

EXPOSE 8585

# 127.0.0.1 rather than localhost: avoids any ::1 resolution ambiguity.
# start-period gives the SQLite migration time to finish on first boot.
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8585)+'/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "server/src/index.js"]
