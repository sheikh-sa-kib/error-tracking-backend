# One backend image for Fingerprint: ingest API, queue worker, and migrations (different commands).
# Build context: the 03-error-tracking folder.
FROM node:22-alpine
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
# shortcut: devDependencies kept because the services run TypeScript through tsx; bundle with tsup to slim it
RUN npm ci -w apps/ingest -w apps/worker -w packages/sdk-core --include-workspace-root --no-audit --no-fund \
 && npm cache clean --force
COPY packages/sdk-core packages/sdk-core
COPY apps/ingest apps/ingest
COPY apps/worker apps/worker
# Shared with the dashboard through a volume: uploaded source maps the worker symbolicates with
RUN mkdir -p /app/data/artifacts && chown node:node /app/data/artifacts
ENV NODE_ENV=production
USER node
CMD ["node", "--import", "tsx", "apps/ingest/src/server.ts"]
