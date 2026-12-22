// ─── Worker Main Process ───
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

async function main() {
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

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    console.log(`\n[Worker] Received ${signal}, closing worker gracefully...`);
    try {
      await eventWorker.close();
      await symbolicateWorker.close();
      await alertWorker.close();
      await dlqManager.close();
      await eventsQueue.close();
      await alertsQueue.close();
      await symbolicateQueue.close();
      await redis.quit();
      await pool.end();
      console.log('[Worker] Worker shut down cleanly.');
      process.exit(0);
    } catch (err) {
      console.error('[Worker] Error during shutdown:', err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[Worker] Fatal error on startup:', err);
  process.exit(1);
});
