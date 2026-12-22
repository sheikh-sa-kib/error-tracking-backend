// ─── Project Key Resolver ───
// Caches project lookups in Redis for 60 seconds.
// Uses negative caching (10s TTL) so unknown or revoked keys cannot hammer Postgres.

import type { Redis } from 'ioredis';
import type { Pool } from 'pg';

export interface ProjectInfo {
  id: string;
  slug: string;
  event_quota_per_min: number;
}

const NOT_FOUND_SENTINEL = '__NOT_FOUND__';

export async function resolveProject(
  key: string,
  redis: Redis,
  pool: Pool
): Promise<ProjectInfo | null> {
  const cacheKey = `fp:proj_key:${key}`;

  // 1. Try Redis cache
  try {
    const cached = await redis.get(cacheKey);
    if (cached) {
      if (cached === NOT_FOUND_SENTINEL) {
        return null;
      }
      return JSON.parse(cached) as ProjectInfo;
    }
  } catch (err) {
    // If Redis read fails, log and fallback to Postgres query
    console.error('Redis cache read failed in resolveProject:', err);
  }

  // 2. Query Postgres on cache miss
  const query = `
    select p.id, p.slug, p.event_quota_per_min
    from project_keys k
    join projects p on p.id = k.project_id
    where k.key = $1
      and (k.retired_at is null or k.retired_at > now() - interval '24 hours')
    limit 1;
  `;

  const { rows } = await pool.query<ProjectInfo>(query, [key]);
  const project = rows[0] ?? null;

  // 3. Cache result in Redis
  try {
    if (project) {
      await redis.setex(cacheKey, 60, JSON.stringify(project));
    } else {
      // Negative cache: 10s TTL to prevent bad keys hammering Postgres
      await redis.setex(cacheKey, 10, NOT_FOUND_SENTINEL);
    }
  } catch (err) {
    console.error('Redis cache write failed in resolveProject:', err);
  }

  return project;
}
