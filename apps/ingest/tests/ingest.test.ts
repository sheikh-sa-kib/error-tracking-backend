import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Redis } from 'ioredis';
import pg from 'pg';
import { Queue } from 'bullmq';
import { buildApp } from '../src/app.js';
import { config } from '../src/config.js';

describe('Ingest API (Phase 3)', () => {
  let redis: Redis;
  let pool: pg.Pool;
  let queue: Queue;
  let validKey: string;

  beforeAll(async () => {
    redis = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
    pool = new pg.Pool({ connectionString: config.databaseUrl });
    queue = new Queue('events', { connection: redis });

    // Look up an existing seeded key
    const res = await pool.query<{ key: string }>(
      `SELECT key FROM project_keys WHERE retired_at IS NULL LIMIT 1`
    );
    if (!res.rows[0]) {
      throw new Error('No valid project key found in database. Run npm run seed first!');
    }
    validKey = res.rows[0].key;
  });

  afterAll(async () => {
    await queue.close();
    await redis.quit();
    await pool.end();
  });

  beforeEach(async () => {
    // Flush the queue and rate limits
    await queue.drain();
  });

  it('GET /healthz returns 200 { status: "ok" }', async () => {
    const app = buildApp({ redis, pool, queue });
    const res = await app.inject({
      method: 'GET',
      url: '/healthz',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
    await app.close();
  });

  it('GET /readyz returns 200 when Redis is connected', async () => {
    const app = buildApp({ redis, pool, queue });
    const res = await app.inject({
      method: 'GET',
      url: '/readyz',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('ready');
    await app.close();
  });

  it('POST /ingest/:key returns 202 on valid envelope', async () => {
    const app = buildApp({ redis, pool, queue });
    const eventId = crypto.randomUUID();

    const res = await app.inject({
      method: 'POST',
      url: `/ingest/${validKey}`,
      payload: {
        sdk: { name: 'fingerprint.browser', version: '0.1.0' },
        sentAt: new Date().toISOString(),
        events: [
          {
            eventId,
            timestamp: new Date().toISOString(),
            level: 'error',
            release: 'web@1.4.2',
            environment: 'production',
            exception: {
              type: 'TypeError',
              value: 'Cannot read properties of null',
              frames: [
                {
                  filename: 'https://app.acme.com/main.js',
                  function: 'render',
                  lineno: 42,
                  colno: 10,
                  inApp: true,
                },
              ],
            },
          },
        ],
      },
    });

    expect(res.statusCode).toBe(202);
    const body = res.json();
    expect(body.accepted).toBe(1);
    expect(body.dropped).toBe(0);
    expect(body.sampled).toBe(false);
    expect(body.eventIds).toContain(eventId);
    await app.close();
  });

  it('POST /ingest/:key returns 400 on invalid envelope (unknown sdk)', async () => {
    const app = buildApp({ redis, pool, queue });
    const res = await app.inject({
      method: 'POST',
      url: `/ingest/${validKey}`,
      payload: {
        sdk: { name: 'malicious.sdk', version: '1.0.0' },
        events: [],
      },
    });

    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.error.code).toBe('ENVELOPE_INVALID');
    await app.close();
  });

  it('POST /ingest/:key returns 400 on empty events array', async () => {
    const app = buildApp({ redis, pool, queue });
    const res = await app.inject({
      method: 'POST',
      url: `/ingest/${validKey}`,
      payload: {
        sdk: { name: 'fingerprint.browser', version: '0.1.0' },
        events: [], // minItems: 1
      },
    });

    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.error.code).toBe('ENVELOPE_INVALID');
    await app.close();
  });

  it('POST /ingest/:key returns 401 on unknown key and negatively caches', async () => {
    const app = buildApp({ redis, pool, queue });
    const badKey = 'fp_bad_unknown_key_999';

    // Clear any previous cache
    await redis.del(`fp:proj_key:${badKey}`);

    const res1 = await app.inject({
      method: 'POST',
      url: `/ingest/${badKey}`,
      payload: {
        sdk: { name: 'fingerprint.browser', version: '0.1.0' },
        events: [{ eventId: crypto.randomUUID(), timestamp: new Date().toISOString(), level: 'error' }],
      },
    });

    expect(res1.statusCode).toBe(401);
    expect(res1.json().error.code).toBe('INVALID_KEY');

    // Verify negative cache in Redis
    const cached = await redis.get(`fp:proj_key:${badKey}`);
    expect(cached).toBe('__NOT_FOUND__');

    // Second request hits negative cache without hitting DB
    const querySpy = vi.spyOn(pool, 'query');
    const res2 = await app.inject({
      method: 'POST',
      url: `/ingest/${badKey}`,
      payload: {
        sdk: { name: 'fingerprint.browser', version: '0.1.0' },
        events: [{ eventId: crypto.randomUUID(), timestamp: new Date().toISOString(), level: 'error' }],
      },
    });

    expect(res2.statusCode).toBe(401);
    expect(querySpy).not.toHaveBeenCalled();
    querySpy.mockRestore();

    await app.close();
  });

  it('POST /ingest/:key makes ZERO Postgres queries on a warm cache', async () => {
    const app = buildApp({ redis, pool, queue });
    const payload = {
      sdk: { name: 'fingerprint.browser', version: '0.1.0' },
      events: [
        {
          eventId: crypto.randomUUID(),
          timestamp: new Date().toISOString(),
          level: 'info' as const,
        },
      ],
    };

    // Warm the key cache first
    const warmRes = await app.inject({
      method: 'POST',
      url: `/ingest/${validKey}`,
      payload,
    });
    expect(warmRes.statusCode).toBe(202);

    // Spy on Postgres pool.query
    const querySpy = vi.spyOn(pool, 'query');

    // Subsequent requests on warm cache must NEVER query Postgres
    for (let i = 0; i < 5; i++) {
      const res = await app.inject({
        method: 'POST',
        url: `/ingest/${validKey}`,
        payload: {
          sdk: { name: 'fingerprint.browser', version: '0.1.0' },
          events: [
            {
              eventId: crypto.randomUUID(),
              timestamp: new Date().toISOString(),
              level: 'info' as const,
            },
          ],
        },
      });
      expect(res.statusCode).toBe(202);
    }

    expect(querySpy).toHaveBeenCalledTimes(0);
    querySpy.mockRestore();
    await app.close();
  });

  it('POST /ingest/:key returns 413 when payload exceeds 200KB bodyLimit', async () => {
    const app = buildApp({ redis, pool, queue });
    // Construct payload larger than 200,000 bytes
    const hugeMessage = 'A'.repeat(250_000);

    const res = await app.inject({
      method: 'POST',
      url: `/ingest/${validKey}`,
      payload: {
        sdk: { name: 'fingerprint.browser', version: '0.1.0' },
        events: [
          {
            eventId: crypto.randomUUID(),
            timestamp: new Date().toISOString(),
            level: 'error',
            message: hugeMessage,
          },
        ],
      },
    });

    expect(res.statusCode).toBe(413);
    expect(res.json().error.code).toBe('PAYLOAD_TOO_LARGE');
    await app.close();
  });

  it('POST /ingest/:key returns 429 when rate limit is exceeded', async () => {
    const app = buildApp({ redis, pool, queue });

    // Mock rate limiter take to return false
    const mockRateLimiter = {
      take: async () => false,
    } as any;

    const rateLimitedApp = buildApp({
      redis,
      pool,
      queue,
      rateLimiter: mockRateLimiter,
    });

    const res = await rateLimitedApp.inject({
      method: 'POST',
      url: `/ingest/${validKey}`,
      payload: {
        sdk: { name: 'fingerprint.browser', version: '0.1.0' },
        events: [{ eventId: crypto.randomUUID(), timestamp: new Date().toISOString(), level: 'error' }],
      },
    });

    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe('5');
    expect(res.json().error.code).toBe('RATE_LIMITED');
    await rateLimitedApp.close();
    await app.close();
  });

  it('POST /ingest/:key returns 503 when Redis is down/unreachable', async () => {
    // Mock a disconnected Redis client
    const brokenRedis = {
      status: 'disconnected',
      ping: async () => {
        throw new Error('Connection refused');
      },
      get: async () => {
        throw new Error('Connection refused');
      },
      setex: async () => {
        throw new Error('Connection refused');
      },
      eval: async () => 1,
    } as any;

    const brokenApp = buildApp({
      redis: brokenRedis,
      pool,
      queue,
    });

    const res = await brokenApp.inject({
      method: 'POST',
      url: `/ingest/${validKey}`,
      payload: {
        sdk: { name: 'fingerprint.browser', version: '0.1.0' },
        events: [{ eventId: crypto.randomUUID(), timestamp: new Date().toISOString(), level: 'error' }],
      },
    });

    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('SERVICE_UNAVAILABLE');
    await brokenApp.close();
  });

  it('BullMQ jobId: eventId ensures same eventId twice adds only one job', async () => {
    const app = buildApp({ redis, pool, queue });
    const duplicateEventId = crypto.randomUUID();

    // First send
    const res1 = await app.inject({
      method: 'POST',
      url: `/ingest/${validKey}`,
      payload: {
        sdk: { name: 'fingerprint.browser', version: '0.1.0' },
        events: [{ eventId: duplicateEventId, timestamp: new Date().toISOString(), level: 'error' }],
      },
    });
    expect(res1.statusCode).toBe(202);

    // Second send with same eventId (retry scenario)
    const res2 = await app.inject({
      method: 'POST',
      url: `/ingest/${validKey}`,
      payload: {
        sdk: { name: 'fingerprint.browser', version: '0.1.0' },
        events: [{ eventId: duplicateEventId, timestamp: new Date().toISOString(), level: 'error' }],
      },
    });
    expect(res2.statusCode).toBe(202);

    // Verify queue only contains 1 job with that jobId
    const job = await queue.getJob(duplicateEventId);
    expect(job).not.toBeNull();
    expect(job?.id).toBe(duplicateEventId);

    const count = await queue.count();
    expect(count).toBe(1);

    await app.close();
  });

  it('GET /metrics returns Prometheus format counters and latencies', async () => {
    const app = buildApp({ redis, pool, queue });
    const res = await app.inject({
      method: 'GET',
      url: '/metrics',
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    const body = res.body;
    expect(body).toContain('ingest_requests_total');
    expect(body).toContain('ingest_events_accepted_total');
    expect(body).toContain('ingest_latency_ms');
    await app.close();
  });
});
