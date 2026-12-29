# Build context: the repository root.
#   docker build -f infra/docker/api.Dockerfile --target runtime -t dp-api:local .
#   docker build -f infra/docker/api.Dockerfile --target tools   -t dp-tools:local .

# --- all dependencies, compiled API, migrations and operator scripts ----------
# Based on the full Debian image: the Prisma migration engine needs OpenSSL.
FROM node:24-bookworm AS tools
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/prisma.config.ts apps/api/
COPY apps/api/prisma apps/api/prisma
# The web package.json is needed for the lock file to match the workspaces.
COPY apps/web/package.json apps/web/
RUN npm ci -w apps/api --include-workspace-root --no-audit --no-fund
COPY apps/api apps/api
RUN npm run build -w apps/api && chown -R node:node /app/apps/api
USER node
# Default command: apply every pending migration, then stop.
CMD ["npm", "run", "db:migrate"]

# --- production dependencies only ---------------------------------------------
FROM node:24-bookworm-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# --ignore-scripts: the postinstall step (prisma generate) needs a dev package;
# the generated client is copied in compiled form below.
RUN npm ci -w apps/api --omit=dev --ignore-scripts --no-audit --no-fund

# --- what runs in staging and production --------------------------------------
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=tools /app/apps/api/package.json apps/api/
COPY --from=tools /app/apps/api/dist apps/api/dist
# Read at run time by src/ai/prompts.ts, next to dist/.
COPY --from=tools /app/apps/api/prompts apps/api/prompts
WORKDIR /app/apps/api
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# node is started directly (no npm), so it receives SIGTERM and stops cleanly.
CMD ["node", "--enable-source-maps", "dist/main.js"]
