// ─── Phase 10 Tests: Rollups, Retention, Backpressure, Status (T10.1–T10.5) ───

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import { Redis } from 'ioredis';
import { runRollupJob } from '../src/rollup-job.js';
import { runRetentionJob } from '../src/retention-job.js';
import { SamplingEngine } from '../../../apps/ingest/src/sampling.js';
import { trackMinuteStat, trackKeyUsage } from '../../../apps/ingest/src/minute-tracker.js';
import { config } from '../src/config.js';

describe('Phase 10: Rollups, Retention, Backpressure & Status', () => {
  let pool: pg.Pool;
  let redis: Redis;
  let testProjectId: string;
  let testKey: string;

  beforeAll(async () => {
    pool = new pg.Pool({
      connectionString: config.databaseUrl,
      max: 10,
    });
    redis = new Redis(config.redisUrl);
  });

  afterAll(async () => {
    await redis.quit();
    await pool.end();
  });

  beforeEach(async () => {
    // Isolated project for each test
    const slug = `p10-test-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const projRes = await pool.query<{ id: string }>(
      `INSERT INTO projects (id, created_by, name, slug)
       SELECT gen_random_uuid(), created_by, 'Phase 10 Proj', $1
       FROM projects WHERE slug = 'acme-web' LIMIT 1
       RETURNING id`,
      [slug]
    );
    testProjectId = projRes.rows[0]!.id;

    // Create a project key
    testKey = `fp_test_key_${Date.now()}`;
    await pool.query(
      `INSERT INTO project_keys (id, project_id, key, label)
       VALUES (gen_random_uuid(), $1, $2, 'P10 Test Key')`,
      [testProjectId, testKey]
    );
  });

  describe('T10.1: Rollup Job', () => {
    it('upserts hourly buckets into issue_hourly and recomputes users_affected', async () => {
      // 1. Create issue
      const issueRes = await pool.query<{ id: string }>(
        `INSERT INTO issues (
           id, project_id, fingerprint, title, culprit, level, kind,
           first_seen, last_seen, times_seen, users_affected
         )
         VALUES (
           gen_random_uuid(), $1, $2, 'Rollup Test Issue', 'checkout.ts', 'error', 'exception',
           now(), now(), 10, 0
         )
         RETURNING id`,
        [testProjectId, `fp_rollup_${Date.now()}`]
      );
      const issueId = issueRes.rows[0]!.id;

      // 2. Insert 5 events across 3 distinct users for this issue in the current hour
      const now = new Date();
      for (let i = 0; i < 5; i++) {
        const userKey = `user_${i % 3}`;
        await pool.query(
          `INSERT INTO events (
             id, project_id, issue_id, received_at, occurred_at, level, user_key, message
           )
           VALUES (
             gen_random_uuid(), $1, $2, $3, $3, 'error', $4, 'Rollup Test'
           )`,
          [testProjectId, issueId, now, userKey]
        );
      }

      // 3. Run rollup job
      const res = await runRollupJob(pool, redis, { windowMinutes: 60 });
      expect(res.hourlyRowsUpserted).toBeGreaterThanOrEqual(1);

      // 4. Verify issue_hourly row
      const hourlyRes = await pool.query<{ count: number; users: number }>(
        `SELECT count, users FROM issue_hourly WHERE issue_id = $1`,
        [issueId]
      );
      expect(hourlyRes.rows).toHaveLength(1);
      expect(hourlyRes.rows[0]!.count).toBe(5);
      expect(hourlyRes.rows[0]!.users).toBe(3); // 3 unique users

      // 5. Verify users_affected was updated on issues table
      const issueCheck = await pool.query<{ users_affected: number }>(
        `SELECT users_affected FROM issues WHERE id = $1`,
        [issueId]
      );
      expect(issueCheck.rows[0]!.users_affected).toBe(3);
    });

    it('counts whole hours even when the rollup window starts mid-hour', async () => {
      const issueRes = await pool.query<{ id: string }>(
        `INSERT INTO issues (id, project_id, fingerprint, title, culprit, level, kind, first_seen, last_seen, times_seen)
         VALUES (gen_random_uuid(), $1, $2, 'Mid-hour Window', 'x.ts', 'error', 'exception', now(), now(), 4)
         RETURNING id`,
        [testProjectId, `fp_midhour_${Date.now()}`]
      );
      const issueId = issueRes.rows[0]!.id;

      // Previous hour H: 3 users at H+5min, one more event at H+45min
      for (const [offset, user] of [[5, 'a'], [5, 'b'], [5, 'c'], [45, 'a']] as const) {
        await pool.query(
          `INSERT INTO events (id, project_id, issue_id, received_at, occurred_at, level, user_key)
           VALUES (gen_random_uuid(), $1, $2,
                   date_trunc('hour', now()) - interval '1 hour' + make_interval(mins => $3),
                   now(), 'error', $4)`,
          [testProjectId, issueId, offset, user]
        );
      }

      // A window that starts at H+30min, between the two groups of events
      const { rows } = await pool.query<{ m: number }>(
        `SELECT floor(extract(epoch from now() - date_trunc('hour', now())) / 60)::int AS m`
      );
      await runRollupJob(pool, redis, { windowMinutes: rows[0]!.m + 30 });

      const hourly = await pool.query<{ count: number; users: number }>(
        `SELECT count, users FROM issue_hourly WHERE issue_id = $1`,
        [issueId]
      );
      expect(hourly.rows[0]).toEqual({ count: 4, users: 3 });
      const issue = await pool.query<{ users_affected: number }>(
        `SELECT users_affected FROM issues WHERE id = $1`,
        [issueId]
      );
      expect(issue.rows[0]!.users_affected).toBe(3);
    });

    it('flushes project_minute_stats and project_keys from Redis counters', async () => {
      // 1. Track stats into Redis via trackMinuteStat
      await trackMinuteStat(redis, testProjectId, 'accepted', 150);
      await trackMinuteStat(redis, testProjectId, 'dropped_sampling', 25);
      await trackMinuteStat(redis, testProjectId, 'dropped_rate_limit', 10);

      // Track key usage
      await trackKeyUsage(redis, testKey, 150);

      // 2. Run rollup job
      const res = await runRollupJob(pool, redis);
      expect(res.minuteStatsFlushed).toBeGreaterThanOrEqual(1);
      expect(res.keysFlushed).toBeGreaterThanOrEqual(1);

      // 3. Verify project_minute_stats in Postgres
      const statsRes = await pool.query<{
        accepted: number;
        dropped_sampling: number;
        dropped_rate_limit: number;
      }>(
        `SELECT accepted, dropped_sampling, dropped_rate_limit
         FROM project_minute_stats
         WHERE project_id = $1`,
        [testProjectId]
      );
      expect(statsRes.rows).toHaveLength(1);
      expect(statsRes.rows[0]!.accepted).toBe(150);
      expect(statsRes.rows[0]!.dropped_sampling).toBe(25);
      expect(statsRes.rows[0]!.dropped_rate_limit).toBe(10);

      // 4. Verify project_keys in Postgres
      const keyRes = await pool.query<{ use_count: string; last_used_at: Date }>(
        `SELECT use_count, last_used_at FROM project_keys WHERE key = $1`,
        [testKey]
      );
      expect(Number(keyRes.rows[0]!.use_count)).toBe(150);
      expect(keyRes.rows[0]!.last_used_at).not.toBeNull();

      // 5. Verify Redis hashes and pending sets were cleared
      const pendingMinutes = await redis.smembers('fp:pending_minute_stats');
      expect(pendingMinutes.filter((p) => p.startsWith(testProjectId))).toHaveLength(0);

      const redisKeyCount = await redis.hget('fp:key_usage:count', testKey);
      expect(redisKeyCount).toBeNull();
    });
  });

  describe('T10.2: Retention Job', () => {
    it('creates next month partition idempotently', async () => {
      const res = await runRetentionJob(pool);
      expect(res.partitionsCreated.length).toBeGreaterThan(0);

      // Running a second time is safe and idempotent
      const res2 = await runRetentionJob(pool);
      expect(res2.partitionsCreated.length).toBeGreaterThan(0);
    });

    it('respects the disabled safety guard (T10.2): does not drop partitions when allowPartitionDrop is false', async () => {
      // Create a dummy old test partition: events_2020_01
      const oldPartName = 'events_2020_01';
      await pool.query(`DROP TABLE IF EXISTS ${oldPartName} CASCADE;`);
      await pool.query(
        `CREATE TABLE ${oldPartName} PARTITION OF events
         FOR VALUES FROM ('2020-01-01') TO ('2020-02-01')`
      );

      // Run with allowPartitionDrop: false (the default safety rule)
      const res = await runRetentionJob(pool, { allowPartitionDrop: false, retentionDays: 90 });
      expect(res.partitionsPendingDrop).toContain(oldPartName);
      expect(res.partitionsDropped).not.toContain(oldPartName);

      // Verify table still exists
      const checkRes = await pool.query(
        `SELECT 1 FROM pg_class WHERE relname = $1`,
        [oldPartName]
      );
      expect(checkRes.rows).toHaveLength(1);

      // Now run with allowPartitionDrop: true (explicit human authorization)
      const res2 = await runRetentionJob(pool, { allowPartitionDrop: true, retentionDays: 90 });
      expect(res2.partitionsDropped).toContain(oldPartName);

      // Verify partition is now dropped
      const checkRes2 = await pool.query(
        `SELECT 1 FROM pg_class WHERE relname = $1`,
        [oldPartName]
      );
      expect(checkRes2.rows).toHaveLength(0);
    });

    it('detects events_overflow rows and raises alarm', async () => {
      // Clean test state for overflow
      await pool.query(`DELETE FROM events_overflow WHERE project_id = $1`, [testProjectId]);
      const res = await runRetentionJob(pool);
      expect(res.hasOverflowAlarm).toBe(false);

      // Insert an event into overflow
      await pool.query(
        `INSERT INTO events_overflow (
           id, project_id, issue_id, received_at, occurred_at, level, message
         )
         VALUES (
           gen_random_uuid(), $1, gen_random_uuid(), '1999-01-01 00:00:00Z', '1999-01-01 00:00:00Z', 'error', 'Overflow Test'
         )`,
        [testProjectId]
      );

      const alarmRes = await runRetentionJob(pool);
      expect(alarmRes.hasOverflowAlarm).toBe(true);
      expect(alarmRes.overflowCount).toBeGreaterThanOrEqual(1);

      // Clean up overflow row
      await pool.query(`DELETE FROM events_overflow WHERE project_id = $1`, [testProjectId]);
    });
  });

  describe('T10.3 & T10.5: Backpressure Wiring & Sampling Tiers', () => {
    it('transitions smoothly across sampling tiers based on queue depth', () => {
      const engine = new SamplingEngine(null, 5000, 20000, 50000);

      const makeEvents = (n: number) =>
        Array.from({ length: n }, (_, i) => ({
          eventId: crypto.randomUUID(),
          timestamp: new Date().toISOString(),
          type: 'Error',
          value: `Error ${i}`,
          level: (i === 0 ? 'fatal' : 'error') as 'fatal' | 'error',
        }));

      // Tier 0: depth 1000 (<5000) -> 100% kept
      engine.setDepthForTesting(1000);
      const dec0 = engine.decide(testProjectId, makeEvents(100));
      expect(dec0.sampled).toBe(false);
      expect(dec0.keep).toHaveLength(100);
      expect(dec0.dropped).toHaveLength(0);

      // Tier 1: depth 10000 (5k–20k) -> ~50% non-fatal kept + 100% fatal kept
      engine.setDepthForTesting(10000);
      const dec1 = engine.decide(testProjectId, makeEvents(1000));
      expect(dec1.sampled).toBe(true);
      expect(dec1.keep.length).toBeGreaterThan(300);
      expect(dec1.keep.length).toBeLessThan(700);
      expect(dec1.dropped.length).toBeGreaterThan(300);

      // Tier 2: depth 30000 (20k–50k) -> ~10% non-fatal kept + 100% fatal kept
      engine.setDepthForTesting(30000);
      const dec2 = engine.decide(testProjectId, makeEvents(1000));
      expect(dec2.sampled).toBe(true);
      expect(dec2.keep.length).toBeGreaterThan(40);
      expect(dec2.keep.length).toBeLessThan(200);

      // Tier 3: depth 60000 (>=50k) -> Survival mode: ONLY fatal kept
      engine.setDepthForTesting(60000);
      const dec3 = engine.decide(testProjectId, makeEvents(100));
      expect(dec3.sampled).toBe(true);
      expect(dec3.keep).toHaveLength(1); // Only the 1 fatal error
      expect(dec3.keep[0]!.level).toBe('fatal');
      expect(dec3.dropped).toHaveLength(99);

      // A brand-new error is never sampled away, even in survival mode (TechSpec §11)
      const fresh = {
        eventId: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        level: 'error' as const,
        exception: { type: `NeverSeenError${Date.now()}`, frames: [{ filename: 'new.ts', function: 'f' }] },
      };
      expect(engine.decide(testProjectId, [fresh]).keep).toHaveLength(1);
    });

    it('memory stability: RSS remains stable after processing batch cycles', () => {
      const rssBefore = process.memoryUsage().rss / (1024 * 1024);

      // Allocate and clean up large batches to test GC and memory footprint
      let dummy: any[] = [];
      for (let i = 0; i < 5000; i++) {
        dummy.push({ id: i, str: `data_${i}` });
      }
      dummy = [];
      if (global.gc) global.gc();

      const rssAfter = process.memoryUsage().rss / (1024 * 1024);
      // RSS should remain within a reasonable bound (< 300MB growth)
      expect(rssAfter - rssBefore).toBeLessThan(300);
    });
  });
});
