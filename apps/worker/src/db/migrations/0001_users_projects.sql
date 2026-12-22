-- Migration 0001: Users and Projects
-- Core entities: users, projects, and project membership

-- uuidv7() function — generates time-ordered UUIDs
-- Postgres 18 may have this natively; fallback implementation:
create or replace function uuidv7() returns uuid
language plpgsql volatile as $$
declare
  unix_ts_ms bigint;
  uuid_bytes bytea;
begin
  unix_ts_ms := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  uuid_bytes := substring(int8send(unix_ts_ms) from 3);                     -- 6 bytes timestamp
  uuid_bytes := uuid_bytes || gen_random_bytes(10);                          -- 10 random bytes
  -- Set version (0111) and variant (10xx)
  uuid_bytes := set_byte(uuid_bytes, 6, (get_byte(uuid_bytes, 6) & 15) | 112); -- version 7
  uuid_bytes := set_byte(uuid_bytes, 8, (get_byte(uuid_bytes, 8) & 63) | 128); -- variant 10
  return encode(uuid_bytes, 'hex')::uuid;
end $$;

create table users (
  id uuid primary key default uuidv7(),
  email citext not null,
  name text not null,
  password_hash text not null,
  created_at timestamptz not null default now()
);
create unique index users_email_key on users (email);

create table projects (
  id            uuid primary key default uuidv7(),
  slug          text not null,
  name          text not null,
  platform      text not null default 'javascript'
                  check (platform in ('javascript','node','other')),
  retention_days integer not null default 30 check (retention_days between 1 and 90),
  event_quota_per_min integer not null default 6000,
  created_by    uuid not null references users(id) on delete restrict,
  created_at    timestamptz not null default now()
);
create unique index projects_slug_key on projects (slug);

create table project_members (
  project_id uuid not null references projects(id) on delete cascade,
  user_id    uuid not null references users(id) on delete cascade,
  role       text not null check (role in ('owner','member')),
  primary key (project_id, user_id)
);
create index project_members_user_idx on project_members (user_id);
