// ─── Redis Token-Bucket Rate Limiter ───
// Enforces event_quota_per_min per project atomically via Redis Lua script.
// Returns boolean indicating whether the batch is allowed.

import type { Redis } from 'ioredis';

const RATE_LIMIT_LUA = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local count = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local ttl = 120

local data = redis.call('HMGET', key, 'tokens', 'last')
local tokens = tonumber(data[1])
local last = tonumber(data[2])

if not tokens then
  tokens = capacity
  last = now
else
  local elapsed = math.max(0, now - last)
  local refill = elapsed * (capacity / 60)
  tokens = math.min(capacity, tokens + refill)
  last = now
end

if tokens >= count then
  tokens = tokens - count
  redis.call('HMSET', key, 'tokens', tokens, 'last', last)
  redis.call('EXPIRE', key, ttl)
  return 1
else
  redis.call('HMSET', key, 'tokens', tokens, 'last', last)
  redis.call('EXPIRE', key, ttl)
  return 0
end
`;

export class RateLimiter {
  constructor(private redis: Redis) {}

  async take(
    projectId: string,
    eventCount: number,
    quotaPerMin: number = 6000
  ): Promise<boolean> {
    const key = `fp:ratelimit:${projectId}`;
    const nowSec = Date.now() / 1000;

    try {
      const result = (await this.redis.eval(
        RATE_LIMIT_LUA,
        1,
        key,
        quotaPerMin.toString(),
        eventCount.toString(),
        nowSec.toString()
      )) as number;

      return result === 1;
    } catch (err) {
      console.error('Rate limiter evaluation error:', err);
      // In fail-open mode, allow traffic if Redis rate limiting script encounters an error
      return true;
    }
  }
}
