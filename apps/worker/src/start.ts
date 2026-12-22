// ─── Worker bootstrap ───
// Boots event worker, dead letter queue manager, and heartbeat.

import { Redis } from 'ioredis';
import pg from 'pg';
import { Queue } from 'bullmq';
import { config } from './config.js';
import { EventWorker } from './worker.js';
import { SymbolicateWorker } from './symbolicate-worker.js';
import { AlertWorker } from './alert-worker.js';
import { DlqManager } from './dlq.js';
import { runRollupJob } from './rollup-job.js';
import { runRetentionJob } from './retention-job.js';

/** Starts the queue workers and scheduled jobs. The returned function stops them all. */
export async function startWorker(): Promise<() => Promise<void>> {
  console.log('[Worker] Starting Fingerprint Worker...');
  console.log(`[Worker] Concurrency: ${config.concurrency}`);

  const redis = new Redis(config.redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });

  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: 20,
  });
  // An idle connection the database drops (Neon suspends) must not crash the process
  pool.on('error', (err) => console.error('[Worker] idle database connection lost', err.message));

  const eventsQueue = new Queue('events', { connection: redis });
  const alertsQueue = new Queue('alerts', { connection: redis });
  const symbolicateQueue = new Queue('symbolicate', { connection: redis });

  const dlqManager = new DlqManager(redis, pool, 'events');
  dlqManager.start(eventsQueue);

  const eventWorker = new EventWorker({
    redis,
    pool,
    concurrency: config.concurrency,
    queues: {
      alerts: alertsQueue,
      symbolicate: symbolicateQueue,
    },
  });

  const symbolicateWorker = new SymbolicateWorker({
    redis,
    pool,
    concurrency: 5,
  });

  const alertWorker = new AlertWorker({
    redis,
    pool,
    concurrency: 5,
  });

  console.log(`[Worker] Worker ${eventWorker.heartbeat.workerId} active and listening on "events" queue.`);
  console.log(`[Worker] Symbolicate worker active and listening on "symbolicate" queue.`);
  console.log(`[Worker] Alert worker active and listening on "alerts" queue.`);

  // 1. Rollup job: every 60s (T10.1)
  const rollupInterval = setInterval(async () => {
    try {
      const res = await runRollupJob(pool, redis);
      if (res.hourlyRowsUpserted > 0 || res.minuteStatsFlushed > 0) {
        console.log(`[Rollup] Upserted ${res.hourlyRowsUpserted} hourly buckets, flushed ${res.minuteStatsFlushed} minute stats in ${res.durationMs}ms`);
      }
    } catch (err) {
      console.error('[Rollup] Error running rollup job:', err);
    }
  }, 60_000);
  rollupInterval.unref();

  // 2. Retention job: runs on startup then every 24h (T10.2)
  runRetentionJob(pool).catch((err) => console.error('[Retention] Startup retention check error:', err));
  const retentionInterval = setInterval(async () => {
    try {
      const res = await runRetentionJob(pool);
      console.log(`[Retention] Job completed in ${res.durationMs}ms, overflow rows: ${res.overflowCount}`);
    } catch (err) {
      console.error('[Retention] Error running daily retention job:', err);
    }
  }, 24 * 3600 * 1000);
  retentionInterval.unref();

  return async () => {
    clearInterval(rollupInterval);
    clearInterval(retentionInterval);
    await eventWorker.close();
    await symbolicateWorker.close();
    await alertWorker.close();
    await dlqManager.close();
    await eventsQueue.close();
    await alertsQueue.close();
    await symbolicateQueue.close();
    await redis.quit();
    await pool.end();
  };
}
