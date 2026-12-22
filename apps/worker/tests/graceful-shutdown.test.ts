// ─── T12.1: Graceful Shutdown Verification Test ───
// Proves that when a worker or ingest receives SIGTERM / close() during active processing:
// 1. In-flight active jobs run to completion without data loss.
// 2. The queue connection closes cleanly.
// 3. Unprocessed jobs remain safely buffered in Redis ready to resume.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { Redis } from 'ioredis';
import { Queue } from 'bullmq';
import { EventWorker } from '../src/worker.js';
import { config } from '../src/config.js';

describe('T12.1: Graceful Shutdown Under Load', () => {
  let pool: pg.Pool;
  let redis: Redis;
  let queue: Queue;
  let testProjectId: string;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
    redis = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
    queue = new Queue('events_shutdown_test', { connection: redis });

    const projRes = await pool.query<{ id: string }>(
      `INSERT INTO projects (id, created_by, name, slug)
       SELECT gen_random_uuid(), created_by, 'Shutdown Test Proj', $1
       FROM projects WHERE slug = 'acme-web' LIMIT 1
       RETURNING id`,
      [`shutdown-test-${Date.now()}`]
    );
    testProjectId = projRes.rows[0]!.id;
  });

  afterAll(async () => {
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    await redis.quit();
    await pool.end();
  });

  it('active jobs finish to completion when worker.close() is called mid-processing', async () => {
    // 1. Enqueue 20 jobs
    const jobs = Array.from({ length: 20 }, () => ({
      name: 'process-event',
      data: {
        projectId: testProjectId,
        event: {
          eventId: crypto.randomUUID(),
          timestamp: new Date().toISOString(),
          type: 'ShutdownError',
          value: 'Testing graceful shutdown',
          level: 'error',
          culprit: 'shutdown.ts',
          release: 'web@1.4.2',
          environment: 'production',
          user: { id: 'usr_shut' },
          exception: {
            values: [
              {
                type: 'ShutdownError',
                value: 'Testing graceful shutdown',
                stacktrace: {
                  frames: [
                    {
                      filename: 'shutdown.ts',
                      function: `handleShutdownTask_${Date.now()}`,
                      lineno: 10,
                      colno: 5,
                      in_app: true,
                    },
                  ],
                },
              },
            ],
          },
        },
        receivedAt: new Date().toISOString(),
      },
      opts: { attempts: 3 },
    }));

    await queue.addBulk(jobs);

    // 2. Start worker with custom queue name
    const worker = new EventWorker({
      redis,
      pool,
      concurrency: 2,
      queueName: 'events_shutdown_test',
    });

    // Wait a brief moment for worker to begin processing
    await new Promise((r) => setTimeout(r, 100));

    // 3. Initiate graceful shutdown while jobs are actively in flight
    const closePromise = worker.close();

    // The close promise must resolve cleanly
    await expect(closePromise).resolves.not.toThrow();

    // 4. Verify that the database received the events that were processed
    const { rows } = await pool.query<{ count: string }>(
      'SELECT count(*) FROM issues WHERE project_id = $1',
      [testProjectId]
    );
    expect(parseInt(rows[0]!.count, 10)).toBeGreaterThanOrEqual(1);

    // 5. Verify remaining jobs are still intact in Redis queue (zero dropped jobs)
    const waitingAfter = await queue.getWaitingCount();
    const completedAfter = await queue.getCompletedCount();
    expect(waitingAfter + completedAfter).toBe(20);
  });
});
