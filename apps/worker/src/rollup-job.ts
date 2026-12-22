// ─── Rollup Job (T10.1) ───
// Runs every minute.
// 1. issue_hourly idempotent upsert (Schema §3.5)
// 2. users_affected recompute for recently-touched issues
// 3. project_minute_stats flush from Redis counters
// 4. project_keys usage flush from Redis counters

import type pg from 'pg';
import type { Redis } from 'ioredis';
import { recomputeUsersAffected } from './db/rollup.js';

export interface RollupOptions {
  windowMinutes?: number;
}

export interface RollupResult {
  hourlyRowsUpserted: number;
  usersAffectedUpdated: number;
  minuteStatsFlushed: number;
  keysFlushed: number;
  durationMs: number;
}

export async function runRollupJob(
  pool: pg.Pool,
  redis: Redis,
  options: RollupOptions = {}
): Promise<RollupResult> {
  const t0 = performance.now();
  const windowMinutes = options.windowMinutes ?? 120; // Default 2 hours window

  // 1. Upsert issue_hourly buckets (Schema §3.5)
  // Idempotent recomputation of whole hours
  const hourlyRes = await pool.query(
    `
    INSERT INTO issue_hourly (issue_id, hour, count, users)
    SELECT
      issue_id,
      date_trunc('hour', received_at) AS hour,
      count(*) AS count,
      count(distinct user_key) AS users
    FROM events
    -- Start on an hour boundary: each run overwrites an hour's count, so a partial first
    -- hour left every hour's final stored count at ~1 minute of events.
    WHERE received_at >= date_trunc('hour', now() - make_interval(mins => $1))
      AND received_at < now() + interval '5 minutes'
      AND issue_id IS NOT NULL
    GROUP BY 1, 2
    ON CONFLICT (issue_id, hour) DO UPDATE
      SET count = excluded.count,
          users = excluded.users;
    `,
    [windowMinutes]
  );
  const hourlyRowsUpserted = hourlyRes.rowCount ?? 0;

  // 2. Recompute users_affected for recently-touched issues, over all their retained events.
  // (Counting only the window's events overwrote the total with a smaller number.)
  const touched = await pool.query<{ issue_id: string }>(
    `SELECT DISTINCT issue_id FROM events WHERE received_at >= now() - make_interval(mins => $1)`,
    [windowMinutes]
  );
  const usersAffectedUpdated =
    touched.rows.length > 0
      ? await recomputeUsersAffected(pool, touched.rows.map((r) => r.issue_id))
      : 0;

  // 3. Flush project_minute_stats from Redis counters
  let minuteStatsFlushed = 0;
  const pendingMinutes = await redis.smembers('fp:pending_minute_stats');
  if (pendingMinutes.length > 0) {
    for (const item of pendingMinutes) {
      const [projectId, minuteBucket] = item.split('|');
      if (!projectId || !minuteBucket) continue;

      const hashKey = `fp:minute_stats:${projectId}:${minuteBucket}`;
      // Claim atomically: an increment landing after this re-adds the item and the hash, so it
      // is flushed next run. (Separate read/delete lost increments, and two workers both
      // flushing the same hash double-counted.)
      const claimed = await redis.multi().srem('fp:pending_minute_stats', item).hgetall(hashKey).del(hashKey).exec();
      const data = (claimed?.[1]?.[1] ?? {}) as Record<string, string>;

      const accepted = parseInt(data['accepted'] || '0', 10);
      const droppedRate = parseInt(data['dropped_rate_limit'] || '0', 10);
      const droppedSampling = parseInt(data['dropped_sampling'] || '0', 10);
      const droppedInvalid = parseInt(data['dropped_invalid'] || '0', 10);

      if (accepted > 0 || droppedRate > 0 || droppedSampling > 0 || droppedInvalid > 0) {
        await pool.query(
          `
          INSERT INTO project_minute_stats (
            project_id, minute, accepted, dropped_rate_limit, dropped_sampling, dropped_invalid
          )
          VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT (project_id, minute) DO UPDATE SET
            accepted = project_minute_stats.accepted + EXCLUDED.accepted,
            dropped_rate_limit = project_minute_stats.dropped_rate_limit + EXCLUDED.dropped_rate_limit,
            dropped_sampling = project_minute_stats.dropped_sampling + EXCLUDED.dropped_sampling,
            dropped_invalid = project_minute_stats.dropped_invalid + EXCLUDED.dropped_invalid;
          `,
          [projectId, minuteBucket, accepted, droppedRate, droppedSampling, droppedInvalid]
        );
        minuteStatsFlushed++;
      }
    }
  }

  // 4. Flush project_keys usage from Redis counters
  let keysFlushed = 0;
  const claimedKeys = await redis
    .multi()
    .hgetall('fp:key_usage:count')
    .hgetall('fp:key_usage:last_used')
    .del('fp:key_usage:count', 'fp:key_usage:last_used')
    .exec(); // atomic read-and-reset, as for minute stats above
  const counts = (claimedKeys?.[0]?.[1] ?? {}) as Record<string, string>;
  const lastUseds = (claimedKeys?.[1]?.[1] ?? {}) as Record<string, string>;

  const keyNames = Object.keys(counts);
  if (keyNames.length > 0) {
    for (const key of keyNames) {
      const count = parseInt(counts[key] || '0', 10);
      const lastUsed = lastUseds[key] || new Date().toISOString();

      if (count > 0) {
        await pool.query(
          `
          UPDATE project_keys
          SET use_count = use_count + $1,
              last_used_at = GREATEST(COALESCE(last_used_at, $2::timestamptz), $2::timestamptz)
          WHERE key = $3;
          `,
          [count, lastUsed, key]
        );
        keysFlushed++;
      }
    }
  }

  const durationMs = Math.round(performance.now() - t0);
  return {
    hourlyRowsUpserted,
    usersAffectedUpdated,
    minuteStatsFlushed,
    keysFlushed,
    durationMs,
  };
}
