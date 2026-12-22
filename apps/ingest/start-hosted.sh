#!/bin/sh
# Single-service hosting (no separate worker or release step): migrate, then serve with the workers inside.
set -eu
# node-postgres treats sslmode=require as verify-full; say so explicitly to silence its warning
DATABASE_URL=$(printf '%s' "$DATABASE_URL" | sed 's/sslmode=require/sslmode=verify-full/')
export DATABASE_URL RUN_WORKER=true
node --import tsx apps/worker/src/db/migrate.ts
exec node --import tsx apps/ingest/src/server.ts
