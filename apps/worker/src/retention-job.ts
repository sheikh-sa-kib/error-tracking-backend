// ─── Retention Job (T10.2) ───
// Runs daily.
// 1. Pre-creates next month's partition (7 days ahead, idempotent)
// 2. DETACH PARTITION CONCURRENTLY then DROP TABLE for partitions older than retention_days
//    ⛔ The drop step ships DISABLED by default until explicitly enabled (safety rule T10.2)
// 3. Deletes issue_hourly rows older than retention
// 4. Deletes notifications older than 90 days (batched 1000)
// 5. Deletes project_minute_stats older than 30 days
// 6. Checks events_overflow and alarms if any rows are found (means a partition was missing)
// 7. Returns summary of partitions created, dropped, rows freed, and duration

import type pg from 'pg';

export interface RetentionOptions {
  allowPartitionDrop?: boolean;
  retentionDays?: number;
}

export interface RetentionResult {
  partitionsCreated: string[];
  partitionsDropped: string[];
  partitionsPendingDrop: string[];
  issueHourlyDeleted: number;
  notificationsDeleted: number;
  minuteStatsDeleted: number;
  overflowCount: number;
  hasOverflowAlarm: boolean;
  durationMs: number;
}

export async function runRetentionJob(
  pool: pg.Pool,
  options: RetentionOptions = {}
): Promise<RetentionResult> {
  const t0 = performance.now();
  const allowPartitionDrop =
    options.allowPartitionDrop ?? process.env['ALLOW_PARTITION_DROP'] === 'true';
  // RETENTION_DAYS (TechSpec §16) used to be ignored in favour of a hardcoded 90. Partitions hold
  // every project's events, so never cut below the longest per-project retention_days.
  const retentionDays =
    options.retentionDays ??
    (
      await pool.query<{ days: number }>(
        `SELECT greatest($1::int, coalesce(max(retention_days), 0)) AS days FROM projects`,
        [parseInt(process.env['RETENTION_DAYS'] ?? '90', 10)]
      )
    ).rows[0]!.days;

  const partitionsCreated: string[] = [];
  const partitionsDropped: string[] = [];
  const partitionsPendingDrop: string[] = [];

  // 1. Create next month partition (idempotent, 7+ days ahead)
  const nextMonthRes = await pool.query<{ next_month: string }>(
    `SELECT to_char(date_trunc('month', now() + interval '1 month'), 'YYYY_MM') AS next_month`
  );
  const nextMonthStr = nextMonthRes.rows[0]!.next_month;
  await pool.query(
    `SELECT create_month_partition((date_trunc('month', now() + interval '1 month'))::date)`
  );
  partitionsCreated.push(`events_${nextMonthStr}`);

  // Also ensure current month partition exists
  const currentMonthRes = await pool.query<{ curr_month: string }>(
    `SELECT to_char(date_trunc('month', now()), 'YYYY_MM') AS curr_month`
  );
  const currMonthStr = currentMonthRes.rows[0]!.curr_month;
  await pool.query(
    `SELECT create_month_partition((date_trunc('month', now()))::date)`
  );
  if (!partitionsCreated.includes(`events_${currMonthStr}`)) {
    partitionsCreated.push(`events_${currMonthStr}`);
  }

  // 2. Inspect partition cutoff for events table
  const cutoffRes = await pool.query<{ cutoff: string }>(
    `SELECT (now() - make_interval(days => $1))::date AS cutoff`,
    [retentionDays]
  );
  const cutoffDate = new Date(cutoffRes.rows[0]!.cutoff);

  // Find all events child partitions
  const partRes = await pool.query<{ relname: string }>(
    `
    SELECT c.relname
    FROM pg_class c
    JOIN pg_inherits i ON i.inhrelid = c.oid
    JOIN pg_class parent ON parent.oid = i.inhparent
    WHERE parent.relname = 'events'
      AND c.relname LIKE 'events_%'
      AND c.relname <> 'events_overflow'
    ORDER BY c.relname;
    `
  );

  for (const row of partRes.rows) {
    const relname = row.relname;
    // Format: events_YYYY_MM
    const match = relname.match(/^events_(\d{4})_(\d{2})$/);
    if (!match) continue;

    const year = parseInt(match[1]!, 10);
    const month = parseInt(match[2]!, 10);
    // Partition end date is the 1st of the subsequent month
    const partitionEndDate = new Date(Date.UTC(year, month, 1));

    if (partitionEndDate <= cutoffDate) {
      if (allowPartitionDrop) {
        try {
          try {
            // Attempt DETACH CONCURRENTLY first to avoid parent table access exclusive lock
            await pool.query(`ALTER TABLE events DETACH PARTITION ${relname} CONCURRENTLY;`);
          } catch (detachErr: any) {
            // If table has a DEFAULT partition (events_overflow), Postgres disallows CONCURRENTLY
            if (detachErr.code === '55000' || detachErr.message?.includes('default partition')) {
              await pool.query(`ALTER TABLE events DETACH PARTITION ${relname};`);
            } else {
              throw detachErr;
            }
          }
          await pool.query(`DROP TABLE ${relname};`);
          partitionsDropped.push(relname);
        } catch (err) {
          console.error(`[Retention] Error dropping partition ${relname}:`, err);
        }
      } else {
        partitionsPendingDrop.push(relname);
        console.warn(
          `[Retention] Partition ${relname} is expired (< ${cutoffDate.toISOString().slice(0, 10)}), but drop step is disabled by default (safety rule T10.2). Set allowPartitionDrop: true to enable.`
        );
      }
    }
  }

  // 3. Delete from issue_hourly where hour < now() - retention
  const hourlyDelRes = await pool.query(
    `DELETE FROM issue_hourly WHERE hour < now() - make_interval(days => $1)`,
    [retentionDays]
  );
  const issueHourlyDeleted = hourlyDelRes.rowCount ?? 0;

  // 4. Delete old notifications (older than 90 days, batched 1000)
  const notifDelRes = await pool.query(
    `
    DELETE FROM notifications
    WHERE id IN (
      SELECT id FROM notifications
      WHERE created_at < now() - interval '90 days'
      LIMIT 1000
    )
    `
  );
  const notificationsDeleted = notifDelRes.rowCount ?? 0;

  // 5. Delete old project_minute_stats (older than 30 days)
  const statsDelRes = await pool.query(
    `DELETE FROM project_minute_stats WHERE minute < now() - interval '30 days'`
  );
  const minuteStatsDeleted = statsDelRes.rowCount ?? 0;

  // 6. Check events_overflow table
  const overflowRes = await pool.query<{ count: string }>(
    `SELECT count(*) AS count FROM events_overflow`
  );
  const overflowCount = parseInt(overflowRes.rows[0]!.count, 10);
  const hasOverflowAlarm = overflowCount > 0;

  if (hasOverflowAlarm) {
    console.error(
      `[Retention Alarm] CRITICAL: events_overflow has ${overflowCount} rows! An event arrived for a missing month partition.`
    );
  }

  const durationMs = Math.round(performance.now() - t0);

  return {
    partitionsCreated,
    partitionsDropped,
    partitionsPendingDrop,
    issueHourlyDeleted,
    notificationsDeleted,
    minuteStatsDeleted,
    overflowCount,
    hasOverflowAlarm,
    durationMs,
  };
}
