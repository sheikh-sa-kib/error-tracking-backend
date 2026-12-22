-- Migration 0003: Issues
-- The mutable, hot table — updated on every event via a single atomic upsert.
--
-- issues_project_fingerprint is THE constraint that makes de-duplication work.
-- The invariant lives in the index, not in application code.

create table issues (
  id             uuid primary key default uuidv7(),
  project_id     uuid not null references projects(id) on delete cascade,
  fingerprint    text not null,                    -- hex, computed by the worker
  title          text not null,                    -- "TypeError: Cannot read properties…"
  culprit        text not null default '',         -- "renderRow(src/rows.js)"
  kind           text not null default 'exception'
                   check (kind in ('exception','message')),
  level          text not null default 'error'
                   check (level in ('debug','info','warning','error','fatal')),
  status         text not null default 'unresolved'
                   check (status in ('unresolved','resolved','ignored','regressed')),
  ignored_until  timestamptz,
  first_seen     timestamptz not null,
  last_seen      timestamptz not null,
  times_seen     bigint not null default 0 check (times_seen >= 0),
  users_affected integer not null default 0,
  grouping_inputs jsonb not null default '{}'::jsonb,   -- the explainer (never queried by content)
  first_release  text,
  last_release   text,
  assigned_to    uuid references users(id) on delete set null,
  resolved_at    timestamptz,
  resolved_by    uuid references users(id) on delete set null,
  created_at     timestamptz not null default now(),

  constraint issues_seen_order check (last_seen >= first_seen)
);

-- THE constraint that makes de-duplication work
create unique index issues_project_fingerprint on issues (project_id, fingerprint);

-- The issue stream, default filter (unresolved/regressed) — partial for 90% of page loads
create index issues_stream_idx on issues (project_id, last_seen desc, id desc)
  where status in ('unresolved','regressed');

-- "All statuses" stream
create index issues_stream_all_idx on issues (project_id, last_seen desc, id desc);

-- Level filter
create index issues_level_idx on issues (project_id, level, last_seen desc);

-- First seen sort
create index issues_first_idx on issues (project_id, first_seen desc);

-- Assigned filter
create index issues_assigned_idx on issues (assigned_to) where assigned_to is not null;

-- Title substring search via trigrams
create index issues_title_trgm on issues using gin (title gin_trgm_ops);

-- NOTE: grouping_inputs is JSONB and is NEVER queried by content — it is display data only.
-- No GIN index. Resist the reflex to add a GIN index on every jsonb column.
