import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool } from './db';
import { redis } from './redis';
import { getCurrentUser, hasProjectAccess, type SessionUser } from './auth';

/** Ingest keys go in browser bundles, so they are identifiers with a quota, not secrets. */
export function newIngestKey(): string {
  return `fp_${crypto.randomBytes(16).toString('hex')}`;
}

export async function insertKey(client: PoolClient | typeof pool, projectId: string, label: string | null) {
  const { rows } = await client.query(
    `INSERT INTO project_keys (project_id, key, label) VALUES ($1, $2, $3)
     RETURNING id, key, label, created_at, retired_at, last_used_at, use_count`,
    [projectId, newIngestKey(), label]
  );
  return rows[0];
}

/** Ingest caches key → project for 60 s; drop the entry so a revoke takes effect now. */
export async function forgetKey(key: string): Promise<void> {
  await redis.del(`fp:proj_key:${key}`).catch(() => {});
}

/** Resolves a project the current user may manage, or the HTTP status to answer with. */
export async function projectForUser(
  slug: string
): Promise<{ user: SessionUser; projectId: string } | { status: 401 | 404 }> {
  const user = await getCurrentUser();
  if (!user) return { status: 401 };
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM projects WHERE slug = $1', [slug]);
  // Same 404 for "doesn't exist" and "not yours": slugs of other people's projects don't leak
  if (!rows[0] || !(await hasProjectAccess(user.id, rows[0].id))) return { status: 404 };
  return { user, projectId: rows[0].id };
}
