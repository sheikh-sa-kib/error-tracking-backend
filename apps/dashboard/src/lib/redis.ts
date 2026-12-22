// ─── Redis Client for Dashboard ───
// Next.js server-side singleton client.

import { Redis } from 'ioredis';

const REDIS_URL = process.env['REDIS_URL'] ?? 'redis://localhost:6381';

const globalForRedis = globalThis as unknown as {
  redisClient?: Redis;
};

export const redis =
  globalForRedis.redisClient ??
  new Redis(REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
  });

if (process.env.NODE_ENV !== 'production') {
  globalForRedis.redisClient = redis;
}
