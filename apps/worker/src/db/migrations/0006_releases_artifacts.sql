-- Migration 0006: Releases and Artifacts
-- Source map artifacts are stored on disk, metadata in Postgres.
-- Never store a 3MB source map in a bytea column.

create table releases (
  id         uuid primary key default uuidv7(),
  project_id uuid not null references projects(id) on delete cascade,
  version    text not null,                  -- 'web@1.4.2'
  created_at timestamptz not null default now(),
  first_event_at timestamptz,
  unique (project_id, version)
);

create table release_artifacts (
  id         uuid primary key default uuidv7(),
  release_id uuid not null references releases(id) on delete cascade,
  name       text not null,                  -- 'app.4f2a.js.map'
  kind       text not null check (kind in ('sourcemap','source')),
  sha256     text not null,
  byte_size  integer not null,
  storage_path text not null,                -- ./data/artifacts/<proj>/<rel>/<name>
  created_at timestamptz not null default now(),
  unique (release_id, name)
);
create index release_artifacts_release_idx on release_artifacts (release_id);
