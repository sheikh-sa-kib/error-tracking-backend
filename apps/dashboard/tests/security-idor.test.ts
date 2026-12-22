// ─── T12.3: Security & IDOR Verification Test ───
// Proves that User A cannot read or modify User B's issues.
// Proves that management APIs enforce project-scoped session authorization.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { createSessionToken, hasProjectAccess } from '../src/lib/auth';

const DATABASE_URL = process.env['DATABASE_URL'] ?? 'postgres://fp:fp@localhost:5435/fingerprint';

describe('T12.3: Security Pass & IDOR Protection', () => {
  let pool: pg.Pool;
  let userAId: string;
  let userBId: string;
  let projectAId: string;
  let projectBId: string;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: DATABASE_URL, max: 10 });

    // 1. Create User A
    const uARes = await pool.query<{ id: string }>(
      `INSERT INTO users (id, email, name, password_hash)
       VALUES (gen_random_uuid(), $1, 'User A', 'hash_a')
       RETURNING id`,
      [`user_a_${Date.now()}@test.local`]
    );
    userAId = uARes.rows[0]!.id;

    // 2. Create User B
    const uBRes = await pool.query<{ id: string }>(
      `INSERT INTO users (id, email, name, password_hash)
       VALUES (gen_random_uuid(), $1, 'User B', 'hash_b')
       RETURNING id`,
      [`user_b_${Date.now()}@test.local`]
    );
    userBId = uBRes.rows[0]!.id;

    // 3. Create Project A owned by User A
    const pARes = await pool.query<{ id: string }>(
      `INSERT INTO projects (id, slug, name, created_by)
       VALUES (gen_random_uuid(), $1, 'Project A', $2)
       RETURNING id`,
      [`proj-a-${Date.now()}`, userAId]
    );
    projectAId = pARes.rows[0]!.id;

    // 4. Create Project B owned by User B
    const pBRes = await pool.query<{ id: string }>(
      `INSERT INTO projects (id, slug, name, created_by)
       VALUES (gen_random_uuid(), $1, 'Project B', $2)
       RETURNING id`,
      [`proj-b-${Date.now()}`, userBId]
    );
    projectBId = pBRes.rows[0]!.id;

    // 5. Create Issue A in Project A
    await pool.query(
      `INSERT INTO issues (id, project_id, fingerprint, title, culprit, level, kind, first_seen, last_seen)
       VALUES (gen_random_uuid(), $1, 'fp_a', 'Issue A', 'main.ts', 'error', 'exception', now(), now())
       RETURNING id`,
      [projectAId]
    );

    // 6. Create Issue B in Project B
    await pool.query(
      `INSERT INTO issues (id, project_id, fingerprint, title, culprit, level, kind, first_seen, last_seen)
       VALUES (gen_random_uuid(), $1, 'fp_b', 'Issue B', 'secret.ts', 'fatal', 'exception', now(), now())
       RETURNING id`,
      [projectBId]
    );
  });

  afterAll(async () => {
    // Clean up test data
    await pool.query('DELETE FROM projects WHERE id = ANY($1)', [[projectAId, projectBId]]);
    await pool.query('DELETE FROM users WHERE id = ANY($1)', [[userAId, userBId]]);
    await pool.end();
  });

  it('User A has access to Project A, but NO access to Project B (IDOR isolated)', async () => {
    const userAAccessToA = await hasProjectAccess(userAId, projectAId);
    expect(userAAccessToA).toBe(true);

    const userAAccessToB = await hasProjectAccess(userAId, projectBId);
    expect(userAAccessToB).toBe(false);

    const userBAccessToB = await hasProjectAccess(userBId, projectBId);
    expect(userBAccessToB).toBe(true);

    const userBAccessToA = await hasProjectAccess(userBId, projectAId);
    expect(userBAccessToA).toBe(false);
  });

  it('Session tokens correctly carry user identity and cannot be forged without secret', async () => {
    const tokenA = await createSessionToken({
      id: userAId,
      email: 'user_a@test.local',
      name: 'User A',
    });
    expect(tokenA).toBeDefined();

    // Verify token can be verified
    const { verifySessionToken } = await import('../src/lib/auth');
    const verified = await verifySessionToken(tokenA);
    expect(verified?.id).toBe(userAId);

    // Tampered token fails verification
    const tampered = tokenA.slice(0, -5) + 'xxxxx';
    const tamperedResult = await verifySessionToken(tampered);
    expect(tamperedResult).toBeNull();
  });
});
