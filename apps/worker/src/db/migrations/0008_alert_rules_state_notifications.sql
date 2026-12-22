-- Migration 0008: Alert Rules, State, and Notifications

create table alert_rules (
  id          uuid primary key default uuidv7(),
  project_id  uuid not null references projects(id) on delete cascade,
  name        text not null,
  trigger     text not null check (trigger in ('new_issue','regression','threshold')),
  threshold_count integer,
  threshold_window_minutes integer,
  min_level   text not null default 'error'
                check (min_level in ('debug','info','warning','error','fatal')),
  cooldown_minutes integer not null default 30 check (cooldown_minutes >= 1),
  webhook_url text,
  webhook_disabled_reason text,
  enabled     boolean not null default true,
  created_at  timestamptz not null default now(),
  constraint threshold_needs_params check (
    trigger <> 'threshold' or (threshold_count is not null and threshold_window_minutes is not null)
  )
);
create index alert_rules_project_idx on alert_rules (project_id) where enabled;

-- One row per (issue, rule): the cooldown ledger.
-- The conditional UPDATE on this table is the entire cooldown mechanism.
-- It is one statement, race-free across N workers, and the third time
-- in these projects that "let the database decide" is the answer.
create table alert_state (
  issue_id        uuid not null references issues(id) on delete cascade,
  rule_id         uuid not null references alert_rules(id) on delete cascade,
  last_notified_at timestamptz,
  notify_count    integer not null default 0,
  suppressed_count bigint not null default 0,
  primary key (issue_id, rule_id)
);

create table notifications (
  id         uuid primary key default uuidv7(),
  project_id uuid not null references projects(id) on delete cascade,
  issue_id   uuid not null references issues(id) on delete cascade,
  rule_id    uuid references alert_rules(id) on delete set null,
  kind       text not null check (kind in ('issue_new','issue_regressed','issue_threshold','digest')),
  payload    jsonb not null default '{}'::jsonb,
  delivery_status text not null default 'pending'
                   check (delivery_status in ('pending','sent','failed','skipped_no_webhook')),
  delivery_attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  sent_at    timestamptz
);
create index notifications_project_idx on notifications (project_id, created_at desc);
create index notifications_issue_idx on notifications (issue_id, created_at desc);
