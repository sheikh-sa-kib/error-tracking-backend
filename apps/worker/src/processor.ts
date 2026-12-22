// ─── Event Processor (The De-duplication Core) ───
// Implements TechSpec §8:
// 1. Normalization & Fingerprinting
// 2. Atomic issue upsert with `xmax = 0` new-issue detection
// 3. Event insert with `ON CONFLICT (id, received_at) DO NOTHING`
// 4. Alerts & Symbolication queueing

import type { Job, Queue } from 'bullmq';
import type { Pool } from 'pg';
import { createHash } from 'node:crypto';
import {
  computeFingerprint,
  type NormalizedEvent,
  type StackFrame,
} from '@fingerprint/core';
import { UnrecoverableError } from './errors.js';
import { loadGroupingRules } from './grouping-rules.js';

export interface ProcessEventData {
  projectId: string;
  event: any;
  receivedAt?: string;
}

export interface ProcessorQueues {
  alerts?: Queue;
  symbolicate?: Queue;
}

const UUID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

function hashUserKey(userId: string, projectSlug: string): string {
  // Decision 5: SHA-256 with per-project salt
  return createHash('sha256')
    .update(`${projectSlug}:${userId}`)
    .digest('hex');
}

export async function processEvent(
  job: Job<ProcessEventData>,
  pool: Pool,
  queues?: ProcessorQueues
): Promise<{ issueId: string; isNew: boolean; status: string }> {
  const { projectId, event, receivedAt } = job.data;

  // 1. Validate payload — throw UnrecoverableError on poison pills (T4.5)
  if (!projectId || !event || !event.eventId) {
    throw new UnrecoverableError('Invalid job payload: missing projectId or eventId');
  }
  // events.id is a uuid: a malformed id would fail the insert on every one of 5 attempts
  if (!UUID_RE.test(event.eventId)) {
    throw new UnrecoverableError(`Invalid eventId (expected a UUID): ${String(event.eventId).slice(0, 64)}`);
  }

  // Verify project exists
  const projRes = await pool.query<{ id: string; slug: string }>(
    'SELECT id, slug FROM projects WHERE id = $1',
    [projectId]
  );
  if (!projRes.rows[0]) {
    throw new UnrecoverableError(`Project not found or deleted: ${projectId}`);
  }
  const project = projRes.rows[0];

  // 2. Normalize and compute fingerprint
  const rawFrames: StackFrame[] = event.exception?.frames ?? [];
  const normalizedEvent: NormalizedEvent = {
    level: (event.level as any) ?? 'error',
    message: event.message ?? undefined,
    exception: event.exception
      ? {
          type: event.exception.type ?? 'Error',
          value: event.exception.value ?? '',
          frames: rawFrames.map((f) => ({
            filename: f.filename ?? '',
            function: f.function ?? '?',
            lineno: f.lineno ?? 0,
            colno: f.colno ?? 0,
            inApp: f.inApp ?? true,
          })),
        }
      : undefined,
    fingerprintOverride: event.fingerprintOverride ?? null,
  };

  const rules = await loadGroupingRules(projectId, pool);
  const { hash: fingerprint, inputs: grouping_inputs } = computeFingerprint(
    normalizedEvent,
    rules
  );

  // Culprit extraction
  let culprit = '';
  if (normalizedEvent.exception?.frames && normalizedEvent.exception.frames.length > 0) {
    const innermost = [...normalizedEvent.exception.frames].reverse().find((f) => f.inApp) ??
      normalizedEvent.exception.frames[normalizedEvent.exception.frames.length - 1];
    if (innermost) {
      culprit = `${innermost.function}(${innermost.filename})`;
    }
  }

  const title = event.exception?.value
    ? `${event.exception.type ?? 'Error'}: ${event.exception.value}`
    : event.message ?? 'Unknown error';

  const kind = event.exception ? 'exception' : 'message';
  const eventReceivedAt = receivedAt ? new Date(receivedAt) : new Date();
  const repeatCount = Math.max(1, Number((event as any).repeat_count ?? event.repeatCount ?? 1));

  // 3. Atomic Issue Upsert (TechSpec §8)
  // `(xmax = 0) as is_new` is PostgreSQL's internal row-version flag:
  // xmax is 0 on fresh INSERT, non-zero on UPDATE.
  // This provides atomic, race-free new-issue detection across N concurrent workers!
  const issueUpsertSql = `
    insert into issues (
      project_id, fingerprint, title, culprit, level, kind,
      first_seen, last_seen, times_seen, grouping_inputs
    )
    values ($1, $2, $3, $4, $5, $6, $7, $7, $9, $8::jsonb)
    on conflict (project_id, fingerprint) do update
      set last_seen  = greatest(issues.last_seen, excluded.last_seen),
          times_seen = issues.times_seen + $9,
          level      = case
                         when issues.level = 'fatal' or excluded.level = 'fatal' then 'fatal'
                         when issues.level = 'error' or excluded.level = 'error' then 'error'
                         when issues.level = 'warning' or excluded.level = 'warning' then 'warning'
                         when issues.level = 'info' or excluded.level = 'info' then 'info'
                         else excluded.level
                       end,
          status     = case when issues.status = 'resolved' then 'regressed'
                            else issues.status end,
          resolved_at = case when issues.status = 'resolved' then null
                             else issues.resolved_at end
    returning id, (xmax = 0) as is_new, status, times_seen,
              -- The resolved -> regressed flip (PRD: "resolved, then seen again"). old.* is
              -- Postgres 18's pre-update row (NULL on insert). Testing the new status instead
              -- was true for every later event of a regressed issue, re-alerting each cooldown.
              coalesce(old.status = 'resolved', false) as just_regressed;
  `;

  const { rows } = await pool.query<{
    id: string;
    is_new: boolean;
    status: string;
    times_seen: string | number;
    just_regressed: boolean;
  }>(issueUpsertSql, [
    projectId,
    fingerprint,
    title.slice(0, 500),
    culprit.slice(0, 500),
    event.level ?? 'error',
    kind,
    eventReceivedAt.toISOString(),
    JSON.stringify(grouping_inputs),
    repeatCount,
  ]);

  const issue = rows[0]!;

  // 4. Insert Event (Idempotent: ON CONFLICT DO NOTHING).
  // The row id MUST be the SDK's eventId: it makes a BullMQ retry of this job a no-op here,
  // and it is the id the symbolicate job looks the event up by. (A generated id made the
  // conflict clause dead code and symbolication never found its event.)
  const userKey = event.user?.id ? hashUserKey(event.user.id, project.slug) : null;
  const needsSymbolication =
    Boolean(event.release) &&
    Boolean(normalizedEvent.exception?.frames && normalizedEvent.exception.frames.length > 0);

  const eventInsertSql = `
    insert into events (
      id, received_at, project_id, issue_id, occurred_at, level, release,
      environment, user_key, message, exception_type, exception_value,
      frames, raw_frames, breadcrumbs, tags, contexts, request,
      symbolication_status, repeat_count
    )
    values (
      $20, $1, $2, $3, $4, $5, $6,
      $7, $8, $9, $10, $11,
      $12::jsonb, $13::jsonb, $14::jsonb, $15::jsonb, $16::jsonb, $17::jsonb,
      $18, $19
    )
    on conflict (id, received_at) do nothing;
  `;

  await pool.query(eventInsertSql, [
    eventReceivedAt.toISOString(),
    projectId,
    issue.id,
    event.timestamp ? new Date(event.timestamp).toISOString() : eventReceivedAt.toISOString(),
    event.level ?? 'error',
    event.release ?? null,
    event.environment ?? 'production',
    userKey,
    event.message ?? null,
    event.exception?.type ?? null,
    event.exception?.value ?? null,
    JSON.stringify(event.exception?.frames ?? []),
    JSON.stringify(rawFrames),
    JSON.stringify(event.breadcrumbs ?? []),
    JSON.stringify(event.tags ?? {}),
    JSON.stringify(event.contexts ?? {}),
    event.request ? JSON.stringify(event.request) : null,
    needsSymbolication ? 'pending' : 'not_needed',
    repeatCount,
    event.eventId,
  ]);

  // 5. Enqueue secondary work
  if (queues?.symbolicate && needsSymbolication) {
    await queues.symbolicate.add('sym', {
      eventId: event.eventId,
      issueId: issue.id,
      release: event.release,
    });
  }

  if (queues?.alerts) {
    await queues.alerts.add('evaluate', {
      issueId: issue.id,
      projectId,
      isNew: issue.is_new,
      justRegressed: issue.just_regressed,
    });
  }

  return {
    issueId: issue.id,
    isNew: issue.is_new,
    status: issue.status,
  };
}
