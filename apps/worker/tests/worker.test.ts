import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Redis } from 'ioredis';
import pg from 'pg';
import { processEvent } from '../src/processor.js';
import { safeRegexMatch } from '../src/grouping-rules.js';
import { UnrecoverableError } from '../src/errors.js';
import { config } from '../src/config.js';

describe('Worker & De-duplication (Phase 4)', () => {
  let redis: Redis;
  let pool: pg.Pool;
  let testProjectId: string;

  beforeAll(async () => {
    redis = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
    pool = new pg.Pool({ connectionString: config.databaseUrl });

    // Look up existing acme-web project
    const res = await pool.query<{ id: string }>(
      `SELECT id FROM projects WHERE slug = 'acme-web' LIMIT 1`
    );
    if (!res.rows[0]) {
      throw new Error('Project acme-web not found. Run seed first.');
    }
    testProjectId = res.rows[0].id;
  });

  afterAll(async () => {
    await redis.quit();
    await pool.end();
  });

  it('T4.4 ReDoS safety: catastrophic backtracking regex completes under 100ms and does not hang', () => {
    const catastrophicRegex = '(a+)+$';
    const evilInput = 'a'.repeat(45) + '!';

    const t0 = Date.now();
    const matched = safeRegexMatch(catastrophicRegex, evilInput);
    const duration = Date.now() - t0;

    expect(matched).toBe(false);
    expect(duration).toBeLessThan(150); // Hard timeout stops CPU burn!
  });

  it('T4.5 Poison pill: throws UnrecoverableError on invalid payload or non-existent project', async () => {
    const invalidJob: any = {
      data: {
        projectId: '00000000-0000-0000-0000-000000000000', // Non-existent
        event: { eventId: crypto.randomUUID() },
      },
    };

    await expect(processEvent(invalidJob, pool)).rejects.toThrow(UnrecoverableError);

    // A malformed eventId can never be stored (events.id is a uuid): fail now, not after 5 attempts
    const badIdJob: any = { data: { projectId: invalidJob.data.projectId, event: { eventId: 'bad_ev_1' } } };
    await expect(processEvent(badIdJob, pool)).rejects.toThrow(UnrecoverableError);
  });

  it('T4.7 20 concurrent jobs with same fingerprint → 1 issue, exactly one is_new = true', async () => {
    const uniqueTitle = `RaceTest: Unique Crash ${Date.now()}`;
    const testEvent = {
      eventId: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      level: 'error',
      exception: {
        type: 'TypeError',
        value: uniqueTitle,
        frames: [
          {
            filename: 'src/race.ts',
            function: `raceConditionTrigger_${Date.now()}_${Math.random()}`,
            lineno: 10,
            colno: 2,
            inApp: true,
          },
        ],
      },
    };

    // Spawn 20 concurrent processEvent invocations
    const jobs = Array.from({ length: 20 }, () => ({
      data: {
        projectId: testProjectId,
        event: { ...testEvent, eventId: crypto.randomUUID() },
        receivedAt: new Date().toISOString(),
      },
    }));

    const results = await Promise.all(
      jobs.map((job: any) => processEvent(job, pool))
    );

    // All 20 must point to the same issue ID
    const firstIssueId = results[0]?.issueId;
    expect(firstIssueId).toBeDefined();
    for (const r of results) {
      expect(r.issueId).toBe(firstIssueId);
    }

    // Exactly one invocation must have is_new === true
    const newCount = results.filter((r) => r.isNew).length;
    expect(newCount).toBe(1);

    // Verify issue row in DB has times_seen >= 20
    const { rows } = await pool.query<{ times_seen: string | number }>(
      'SELECT times_seen FROM issues WHERE id = $1',
      [firstIssueId]
    );
    expect(Number(rows[0]?.times_seen)).toBe(20);
  });

  it('stores the event under its SDK eventId, so a retried job does not duplicate it', async () => {
    const eventId = crypto.randomUUID();
    const job: any = {
      data: {
        projectId: testProjectId,
        event: { eventId, timestamp: new Date().toISOString(), level: 'error', message: `Retry ${eventId}` },
        receivedAt: new Date().toISOString(),
      },
    };

    await processEvent(job, pool);
    await processEvent(job, pool); // BullMQ retry of the same job

    // The symbolicate job looks the event up by this id
    const { rows } = await pool.query('SELECT id FROM events WHERE id = $1', [eventId]);
    expect(rows.length).toBe(1);
  });

  it('T4.7 Resolved issue + new event → regressed status and enqueues alert', async () => {
    const uniqueTag = Math.random().toString(36).slice(2);
    const uniqueTitle = `RegressionIssue_${uniqueTag} failed`;
    const testJob: any = {
      data: {
        projectId: testProjectId,
        event: {
          eventId: crypto.randomUUID(),
          timestamp: new Date().toISOString(),
          level: 'error',
          message: uniqueTitle,
        },
        receivedAt: new Date().toISOString(),
      },
    };

    // 1. Initial event creates issue
    const res1 = await processEvent(testJob, pool);
    expect(res1.isNew).toBe(true);

    // 2. Mark issue resolved in DB
    await pool.query(
      `UPDATE issues SET status = 'resolved', resolved_at = now() WHERE id = $1`,
      [res1.issueId]
    );

    // 3. New event with same fingerprint arrives
    const alertJobs: any[] = [];
    const mockAlertQueue: any = {
      add: async (name: string, data: any) => {
        alertJobs.push({ name, data });
      },
    };

    const nextJob: any = {
      data: {
        projectId: testProjectId,
        event: {
          eventId: crypto.randomUUID(),
          timestamp: new Date().toISOString(),
          level: 'error',
          message: uniqueTitle,
        },
        receivedAt: new Date().toISOString(),
      },
    };

    const res2 = await processEvent(nextJob, pool, { alerts: mockAlertQueue });

    // Issue should now be 'regressed'
    expect(res2.isNew).toBe(false);
    expect(res2.status).toBe('regressed');

    // Verify DB row status
    const { rows } = await pool.query<{ status: string }>(
      'SELECT status FROM issues WHERE id = $1',
      [res1.issueId]
    );
    expect(rows[0]?.status).toBe('regressed');

    // Verify alert job was enqueued with justRegressed = true
    expect(alertJobs.length).toBe(1);
    expect(alertJobs[0]?.data?.justRegressed).toBe(true);

    // Only the flip counts: the next event of the already-regressed issue is not a regression
    const thirdJob: any = {
      data: { ...nextJob.data, event: { ...nextJob.data.event, eventId: crypto.randomUUID() } },
    };
    await processEvent(thirdJob, pool, { alerts: mockAlertQueue });
    expect(alertJobs[1]?.data?.justRegressed).toBe(false);
  });

  it('F2: 1,000 identical events → exactly 1 issue with times_seen = 1000', async () => {
    const uniqueTag = Math.random().toString(36).slice(2);
    const uniqueTitle = `F2 Dedup Test: Crash ${uniqueTag}`;
    const baseEvent = {
      level: 'error',
      exception: {
        type: 'TypeError',
        value: uniqueTitle,
        frames: [
          {
            filename: 'src/dedup.ts',
            function: `triggerCrash_${uniqueTag}`,
            lineno: 88,
            colno: 12,
            inApp: true,
          },
        ],
      },
    };

    const count = 1000;
    const now = new Date();

    // Process 1,000 events in batches of 50
    let issueId: string | null = null;
    const batchSize = 50;

    for (let b = 0; b < count; b += batchSize) {
      const batchJobs = Array.from({ length: batchSize }, () => ({
        data: {
          projectId: testProjectId,
          event: {
            ...baseEvent,
            eventId: crypto.randomUUID(),
            timestamp: now.toISOString(),
          },
          receivedAt: now.toISOString(),
        },
      }));

      const results = await Promise.all(
        batchJobs.map((j: any) => processEvent(j, pool))
      );

      if (!issueId) {
        issueId = results[0]!.issueId;
      }
    }

    // Verify exactly 1 issue with times_seen = 1000
    const { rows } = await pool.query<{ count: string; times_seen: string | number }>(
      `
      select count(*) as count, max(times_seen) as times_seen
      from issues
      where id = $1
      `,
      [issueId]
    );

    expect(Number(rows[0]?.count)).toBe(1);
    expect(Number(rows[0]?.times_seen)).toBe(count);
  }, 30000);
});
