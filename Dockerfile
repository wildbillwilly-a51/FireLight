FROM node:24-alpine AS base
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS builder
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm test && npm run build
RUN node scripts/dependency-notices.mjs

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV FIRELIGHT_DATA_DIR=/data
ENV FIRELIGHT_AUTH_MODE=local
ENV FIRELIGHT_SESSION_SECRET_FILE=/config/session-secret
ENV FIRELIGHT_LOCAL_SETUP_FILE=/config/setup-code

LABEL org.opencontainers.image.title="FireLight" \
      org.opencontainers.image.version="0.1.0-beta.3" \
      org.opencontainers.image.licenses="MIT"
RUN apk add --no-cache ffmpeg

COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/db ./db
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
# The book importer runs as its own Node process (docs/architecture.md,
# "The importer and its limits"): plain .ts files with relative imports only.
COPY --from=builder --chown=node:node /app/src/lib/books ./importer/books
COPY --from=builder --chown=node:node /app/src/lib/text ./importer/text
# The admin command (src/lib/accounts/cli.ts): plain .ts, relative imports only.
COPY --from=builder --chown=node:node /app/src/lib/accounts ./admin/accounts
COPY --from=builder --chown=node:node /app/src/lib/db ./admin/db
COPY --from=builder --chown=node:node /app/src/lib/auth/local.ts ./admin/auth/local.ts
COPY --from=builder --chown=node:node /app/src/lib/books/destination.ts ./admin/books/destination.ts
COPY --from=builder --chown=node:node /app/scripts/bootstrap.mjs ./scripts/bootstrap.mjs
COPY --from=builder --chown=node:node /app/LICENSE /app/NOTICE ./
COPY --from=builder --chown=node:node /app/dependency-notices ./dependency-notices
COPY --from=builder --chown=node:node /app/third-party ./third-party
# Portable backups and restores use Node's built-in SQLite and file APIs.
COPY --from=builder --chown=node:node /app/scripts/firelight-backup.mjs ./scripts/firelight-backup.mjs
# pdf.js for PDF books, used only by the importer child.
COPY --from=deps --chown=node:node /app/node_modules/pdfjs-dist ./importer/node_modules/pdfjs-dist
# Sharp and its platform image codecs run in the importer child too.
COPY --from=deps --chown=node:node /app/node_modules/sharp ./importer/node_modules/sharp
COPY --from=deps --chown=node:node /app/node_modules/@img ./importer/node_modules/@img
COPY --from=deps --chown=node:node /app/node_modules/detect-libc ./importer/node_modules/detect-libc
COPY --from=deps --chown=node:node /app/node_modules/semver ./importer/node_modules/semver
RUN mkdir -p /data /config && chown node:node /data /config && chmod 700 /config

VOLUME ["/data", "/config"]
EXPOSE 3000
USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["/bin/sh", "-c", "node /app/scripts/bootstrap.mjs && exec node /app/server.js"]
