// ─── Redis Minute Stats & Key Usage Tracker ───
// Non-blocking asynchronous counters stored in Redis.
// Flushed to Postgres once a minute by the rollup worker (T10.1).
// Never writes to Postgres on the ingest hot path!

import type { Redis } from 'ioredis';

export type MinuteStatField =
  | 'accepted'
  | 'dropped_rate_limit'
  | 'dropped_sampling'
  | 'dropped_invalid';

export async function trackMinuteStat(
  redis: Redis,
  projectId: string,
  field: MinuteStatField,
  count: number
): Promise<void> {
  if (count <= 0) return;
  try {
    const minuteBucket = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString();
    const hashKey = `fp:minute_stats:${projectId}:${minuteBucket}`;
    const pipeline = redis.pipeline();
    pipeline.hincrby(hashKey, field, count);
    pipeline.expire(hashKey, 7200); // 2 hours TTL
    pipeline.sadd('fp:pending_minute_stats', `${projectId}|${minuteBucket}`);
    await pipeline.exec();
  } catch (err) {
    // Non-fatal, do not break ingest
    console.error('Failed to track minute stat in Redis:', err);
  }
}

export async function trackKeyUsage(
  redis: Redis,
  key: string,
  eventCount: number
): Promise<void> {
  if (eventCount <= 0) return;
  try {
    const nowIso = new Date().toISOString();
    const pipeline = redis.pipeline();
    pipeline.hincrby('fp:key_usage:count', key, eventCount);
    pipeline.hset('fp:key_usage:last_used', key, nowIso);
    await pipeline.exec();
  } catch (err) {
    // Non-fatal, do not break ingest
    console.error('Failed to track key usage in Redis:', err);
  }
}
