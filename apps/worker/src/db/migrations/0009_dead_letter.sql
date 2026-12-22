-- Migration 0009: Dead Letter Queue
-- A DLQ nobody looks at is a bin. Keep the payload so a replay is possible,
-- keep the error so the cause is findable, and show the count in the UI.

create table dead_letter (
  id          uuid primary key default uuidv7(),
  queue       text not null,
  job_id      text not null,
  job_name    text not null,
  payload     jsonb not null,
  error_message text not null,
  error_stack text,
  attempts    integer not null,
  first_failed_at timestamptz not null,
  last_failed_at  timestamptz not null,
  replayed_at timestamptz,
  replayed_by uuid references users(id) on delete set null,
  created_at  timestamptz not null default now()
);
create unique index dead_letter_job_key on dead_letter (queue, job_id);
create index dead_letter_open_idx on dead_letter (created_at desc) where replayed_at is null;
