// ─── Ingest Server Entry Point ───
// Boots Fastify on port 4200, connects to Redis and Postgres.
// Graceful shutdown closes Fastify, Redis, and Postgres connections.

import { Redis } from 'ioredis';
import pg from 'pg';
import { buildApp } from './app.js';
import { config } from './config.js';

async function main() {
  console.log(`[Ingest] Starting Ingest Server on port ${config.port}...`);

  const redis = new Redis(config.redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });

  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: 10,
  });

  pool.on('error', (err) => console.error('[Ingest] idle database connection lost', err.message));

  const app = buildApp({ redis, pool });

  try {
    const address = await app.listen({ port: config.port, host: config.host });
    console.log(`[Ingest] Server listening on ${address}`);
    console.log(`[Ingest] Ready: POST ${address}/ingest/:key`);
    console.log(`[Ingest] Health: GET ${address}/healthz, GET ${address}/readyz`);
    console.log(`[Ingest] Metrics: GET ${address}/metrics`);
  } catch (err) {
    console.error('[Ingest] Failed to start server:', err);
    process.exit(1);
  }

  // Hosts with a single free service run the workers inside this process
  const stopWorker =
    process.env['RUN_WORKER'] === 'true'
      ? await (await import('../../worker/src/start.js')).startWorker()
      : null;

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    console.log(`\n[Ingest] Received ${signal}, closing server...`);
    try {
      await app.close();
      await stopWorker?.();
      await redis.quit();
      await pool.end();
      console.log('[Ingest] Closed all connections cleanly.');
      process.exit(0);
    } catch (err) {
      console.error('[Ingest] Error during shutdown:', err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[Ingest] Fatal startup error:', err);
  process.exit(1);
});
