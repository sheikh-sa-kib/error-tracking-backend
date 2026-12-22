// Project creation and ingest-key lifecycle through the real route handlers + the real ingest resolver.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import pg from 'pg';
import { Redis } from 'ioredis';

const auth = vi.hoisted(() => ({ user: null as null | { id: string; email: string; name: string } }));
vi.mock('@/lib/auth', async (orig) => ({ ...(await orig<object>()), getCurrentUser: async () => auth.user }));

import { POST as createProject } from '../src/app/api/projects/route';
import { GET as listKeys, POST as createKey } from '../src/app/api/projects/[slug]/keys/route';
import { DELETE as revokeKey } from '../src/app/api/projects/[slug]/keys/[id]/route';
import { resolveProject } from '../../ingest/src/project-resolver';
import { GET as listIssues } from '../src/app/api/issues/route';

const DATABASE_URL = process.env['DATABASE_URL'] ?? 'postgres://fp:fp@localhost:5435/fingerprint';
const json = (body: object) => new Request('http://t/x', { method: 'POST', body: JSON.stringify(body) });

describe('projects + ingest keys', () => {
  let pool: pg.Pool;
  let redis: Redis;
  const users: Record<'a' | 'b', { id: string; email: string; name: string }> = {} as never;
  const slug = `keys-${Date.now()}`;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: DATABASE_URL });
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6381');
    for (const k of ['a', 'b'] as const) {
      const email = `keys_${k}_${Date.now()}@test.local`;
      const { rows } = await pool.query(`INSERT INTO users (email, name, password_hash) VALUES ($1, $2, 'x') RETURNING id`, [email, `Keys ${k}`]);
      users[k] = { id: rows[0].id, email, name: `Keys ${k}` };
    }
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM projects WHERE slug = $1`, [slug]);
    await pool.query(`DELETE FROM users WHERE id = ANY($1)`, [[users.a.id, users.b.id]]);
    await pool.end();
    redis.disconnect();
  });

  it('create → rotate keeps the old key for 24 h → revoke stops it at once → other users see 404', async () => {
    auth.user = users.a;
    const created = await createProject(json({ name: 'Keys test', slug, platform: 'node' }));
    expect(created.status).toBe(201);
    const first = (await created.json()).key;
    expect((await resolveProject(first.key, redis, pool))?.slug).toBe(slug); // now cached for 60 s

    const ctx = { params: Promise.resolve({ slug }) };
    const rotated = await createKey(json({ rotate: first.id }), ctx);
    expect(rotated.status).toBe(201);
    const second = (await rotated.json()).key;
    const states = (await (await listKeys(new Request('http://t'), ctx)).json()).keys.map((k: { key: string; state: string }) => [k.key, k.state]);
    expect(states).toEqual(expect.arrayContaining([[first.key, 'expiring'], [second.key, 'active']]));
    await redis.del(`fp:proj_key:${first.key}`);
    expect(await resolveProject(first.key, redis, pool)).not.toBeNull(); // still inside the overlap

    const revoked = await revokeKey(new Request('http://t'), { params: Promise.resolve({ slug, id: first.id }) });
    expect(revoked.status).toBe(204);
    expect(await resolveProject(first.key, redis, pool)).toBeNull(); // cache entry was dropped
    expect(await resolveProject(second.key, redis, pool)).not.toBeNull();

    auth.user = users.b;
    expect((await listKeys(new Request('http://t'), ctx)).status).toBe(404);
    expect((await revokeKey(new Request('http://t'), { params: Promise.resolve({ slug, id: second.id }) })).status).toBe(404);
  });

  it('rejects a duplicate slug and anonymous callers', async () => {
    auth.user = users.a;
    expect((await createProject(json({ name: 'dup', slug }))).status).toBe(409);
    auth.user = null;
    expect((await createProject(json({ name: 'x', slug: 'anon-proj' }))).status).toBe(401);
  });

  it('issue stream filters by environment', async () => {
    const { rows } = await pool.query(`SELECT id, email, name FROM users WHERE email = 'you@fingerprint.test'`);
    auth.user = rows[0];
    const count = async (env: string) =>
      (await (await listIssues(new Request(`http://t/api/issues?project=acme-web&status=all&environment=${env}`))).json()).issues.length;
    expect(await count('production')).toBeGreaterThan(0);
    expect(await count('no-such-env')).toBe(0);
  });
});
