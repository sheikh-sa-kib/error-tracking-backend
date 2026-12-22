# Fingerprint dashboard (Next.js standalone). Build context: the 03-error-tracking folder.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/sdk-core/package.json packages/sdk-core/
COPY packages/sdk-browser/package.json packages/sdk-browser/
COPY packages/sdk-node/package.json packages/sdk-node/
COPY apps/ingest/package.json apps/ingest/
COPY apps/worker/package.json apps/worker/
COPY apps/dashboard/package.json apps/dashboard/
COPY apps/example-app/package.json apps/example-app/
COPY apps/webhook-receiver/package.json apps/webhook-receiver/
RUN npm ci -w apps/dashboard --include-workspace-root --no-audit --no-fund
COPY tsconfig.json ./
COPY packages packages
COPY apps/dashboard apps/dashboard
ENV NEXT_TELEMETRY_DISABLED=1
# JWT_SECRET is read at module load; a build-only dummy lets `next build` evaluate routes.
RUN JWT_SECRET=build-only-not-a-secret-build-only npm -w apps/dashboard run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/apps/dashboard/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/dashboard/.next/static ./apps/dashboard/.next/static
RUN mkdir -p /app/data/artifacts && chown node:node /app/data/artifacts
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/sign-in >/dev/null || exit 1
CMD ["node", "apps/dashboard/server.js"]
