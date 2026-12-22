-- Migration 0007: Grouping Rules
-- Per-project overrides for fingerprint grouping.
-- Regexes from users are UNTRUSTED INPUT for the regex engine — validate, compile once,
-- and impose a length cap plus a match timeout, or a catastrophic-backtracking pattern
-- will pin a worker CPU at 100%. This is ReDoS.

create table grouping_rules (
  id          uuid primary key default uuidv7(),
  project_id  uuid not null references projects(id) on delete cascade,
  priority    integer not null default 100,
  match_type  text not null check (match_type in ('exception_type','message_regex','path_glob')),
  match_value text not null,
  fingerprint text[] not null,        -- e.g. ARRAY['timeout','{{ transaction }}']
  enabled     boolean not null default true,
  created_at  timestamptz not null default now()
);
create index grouping_rules_project_idx on grouping_rules (project_id, priority)
  where enabled;
