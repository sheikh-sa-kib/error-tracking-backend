-- Migration 0011: Partition Helper Functions
-- Called by the retention job. Idempotent by design — can run every day safely.

-- Create a monthly partition for events if it doesn't already exist
create or replace function create_month_partition(p_month date) returns void
language plpgsql as $$
declare
  tbl text := 'events_' || to_char(p_month, 'YYYY_MM');
begin
  if not exists (select 1 from pg_class where relname = tbl) then
    execute format(
      'create table %I partition of events for values from (%L) to (%L)',
      tbl, p_month, (p_month + interval '1 month')::date
    );
    raise notice 'created partition %', tbl;
  end if;
end $$;

-- Drop partitions older than the retention period
-- Uses DETACH CONCURRENTLY to avoid an ACCESS EXCLUSIVE lock on the parent
-- that would block all inserts. This is the operational detail that matters.
create or replace function drop_old_partitions(p_retention_days integer) returns void
language plpgsql as $$
declare
  cutoff date := (now() - make_interval(days => p_retention_days))::date;
  tbl record;
begin
  for tbl in
    select c.relname
    from pg_class c
    join pg_inherits i on i.inhrelid = c.oid
    join pg_class parent on parent.oid = i.inhparent
    where parent.relname = 'events'
      and c.relname like 'events_%'
      and c.relname <> 'events_overflow'
    order by c.relname
  loop
    -- Parse the year and month from the partition name
    declare
      parts text[] := string_to_array(replace(tbl.relname, 'events_', ''), '_');
      partition_date date;
    begin
      if array_length(parts, 1) = 2 then
        partition_date := (parts[1] || '-' || parts[2] || '-01')::date;
        if partition_date + interval '1 month' <= cutoff then
          execute format('alter table events detach partition %I concurrently', tbl.relname);
          execute format('drop table %I', tbl.relname);
          raise notice 'dropped partition %', tbl.relname;
        end if;
      end if;
    end;
  end loop;
end $$;

-- Schema versioning table for tracking applied migrations
create table if not exists schema_migrations (
  version text primary key,
  applied_at timestamptz not null default now()
);
