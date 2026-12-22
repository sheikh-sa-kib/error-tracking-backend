-- Migration 0005: Issue Hourly (sparkline source)
-- Maintained by the rollup job every minute.
-- Without this table, rendering 25 sparklines would mean 25 aggregate queries
-- over millions of event rows on every page load.

create table issue_hourly (
  issue_id  uuid not null references issues(id) on delete cascade,
  hour      timestamptz not null,        -- date_trunc('hour', received_at)
  count     integer not null default 0,
  users     integer not null default 0,
  primary key (issue_id, hour)
);
create index issue_hourly_hour_idx on issue_hourly (hour);
