-- Migration 0010: Project Minute Stats
-- The honesty table: tracks what was accepted, dropped, and sampled.
-- Written from Redis counters by a worker once a minute (never from the ingest handler).
-- This is what lets the UI say "12,400 events sampled in the last hour"
-- instead of silently lying about completeness.

create table project_minute_stats (
  project_id uuid not null references projects(id) on delete cascade,
  minute     timestamptz not null,
  accepted   integer not null default 0,
  dropped_rate_limit integer not null default 0,
  dropped_sampling   integer not null default 0,
  dropped_invalid    integer not null default 0,
  primary key (project_id, minute)
);
create index project_minute_stats_minute_idx on project_minute_stats (minute);
