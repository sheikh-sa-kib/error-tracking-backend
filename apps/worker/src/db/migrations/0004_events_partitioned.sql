-- Migration 0004: Events (partitioned)
-- The write-heavy, partitioned table. Gets EXACTLY three indexes.
--
-- PK is (id, received_at) because a partitioned table's PK must include the partition key.
-- This surprises people. Lookups by id must include a date range or scan all partitions.
--
-- occurred_at is the client timestamp (may be skewed by years!).
-- Always partition and sort by received_at (server time, trustworthy).

create table events (
  id            uuid not null default uuidv7(),
  received_at   timestamptz not null,                -- PARTITION KEY
  project_id    uuid not null,
  issue_id      uuid not null,
  occurred_at   timestamptz not null,                -- client timestamp
  level         text not null,
  release       text,
  environment   text not null default 'production',
  user_key      text,                                -- hashed user id, for users_affected
  message       text,
  exception_type text,
  exception_value text,
  frames        jsonb not null default '[]'::jsonb,  -- resolved frames after symbolication
  raw_frames    jsonb not null default '[]'::jsonb,  -- as received, for re-symbolication
  breadcrumbs   jsonb not null default '[]'::jsonb,
  tags          jsonb not null default '{}'::jsonb,
  contexts      jsonb not null default '{}'::jsonb,
  request       jsonb,
  symbolication_status text not null default 'pending'
                  check (symbolication_status in ('pending','ok','no_map','failed','not_needed')),
  symbolication_error text,
  repeat_count  integer not null default 1,          -- from SDK-side dedup

  primary key (id, received_at)
) partition by range (received_at);

-- Index 1: "latest events for this issue" (the only common read)
create index events_issue_idx on events (issue_id, received_at desc);

-- Index 2: distinct users per issue, for users_affected recomputation
create index events_user_idx on events (issue_id, user_key) where user_key is not null;

-- Index 3: the retention/rollup scan
create index events_project_time_idx on events (project_id, received_at desc);

-- Deliberately absent: any index on tags, frames, contexts, breadcrumbs.
-- They are read as a blob with the event and never filtered on in v1.

-- Create initial partitions: current month, previous month, next month
-- Plus a DEFAULT partition as the safety net for missing partitions.

do $$
declare
  cur_month date := date_trunc('month', now())::date;
  prev_month_2 date := (date_trunc('month', now()) - interval '2 months')::date;
  prev_month date := (date_trunc('month', now()) - interval '1 month')::date;
  next_month date := (date_trunc('month', now()) + interval '1 month')::date;
  month_after date := (date_trunc('month', now()) + interval '2 months')::date;
begin
  execute format(
    'create table events_%s partition of events for values from (%L) to (%L)',
    to_char(prev_month_2, 'YYYY_MM'), prev_month_2, prev_month
  );
  execute format(
    'create table events_%s partition of events for values from (%L) to (%L)',
    to_char(prev_month, 'YYYY_MM'), prev_month, cur_month
  );
  execute format(
    'create table events_%s partition of events for values from (%L) to (%L)',
    to_char(cur_month, 'YYYY_MM'), cur_month, next_month
  );
  execute format(
    'create table events_%s partition of events for values from (%L) to (%L)',
    to_char(next_month, 'YYYY_MM'), next_month, month_after
  );
end $$;

-- Safety net: catch events with out-of-range dates
create table events_overflow partition of events default;
-- Monitor this: anything landing here means a partition is missing!
