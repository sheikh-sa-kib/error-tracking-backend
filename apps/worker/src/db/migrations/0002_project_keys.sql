-- Migration 0002: Project Keys
-- Ingest keys with a 24h rotation overlap window.
--
-- IMPORTANT: The ingest key is NOT a secret — it ships in browser bundles.
-- Never treat it as an auth credential for anything but "accept events into this project".
--
-- last_used_at / use_count are updated ASYNCHRONOUSLY by a worker (batched from Redis counters),
-- never in the ingest handler. An UPDATE per ingested event puts a Postgres write on the hot path
-- — the exact thing this architecture exists to avoid.

create table project_keys (
  id         uuid primary key default uuidv7(),
  project_id uuid not null references projects(id) on delete cascade,
  key        text not null,
  label      text,
  created_at timestamptz not null default now(),
  retired_at timestamptz,             -- set on rotation; valid until + 24h
  last_used_at timestamptz,
  use_count  bigint not null default 0
);
create unique index project_keys_key on project_keys (key);
create index project_keys_project_idx on project_keys (project_id)
  where retired_at is null;
