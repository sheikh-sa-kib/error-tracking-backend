import { NextResponse } from 'next/server';
import { z } from 'zod';
import { pool } from '@/lib/db';
import { insertKey, projectForUser } from '@/lib/projects';

type Ctx = { params: Promise<{ slug: string }> };

// GET /api/projects/:slug/keys — active keys plus keys still inside their 24 h rotation overlap
export async function GET(_req: Request, { params }: Ctx) {
  const p = await projectForUser((await params).slug);
  if ('status' in p) return NextResponse.json({ error: 'Not found' }, { status: p.status });
  const { rows } = await pool.query(
    `SELECT id, key, label, created_at, retired_at, last_used_at, use_count,
            CASE WHEN retired_at IS NULL THEN 'active' ELSE 'expiring' END AS state,
            retired_at + interval '24 hours' AS valid_until
       FROM project_keys
      WHERE project_id = $1 AND (retired_at IS NULL OR retired_at > now() - interval '24 hours')
      ORDER BY created_at DESC`,
    [p.projectId]
  );
  return NextResponse.json({ keys: rows });
}

const CreateSchema = z.object({
  label: z.string().trim().max(60).optional(),
  rotate: z.string().uuid().optional(), // key to retire: it keeps working for 24 h
});

// POST /api/projects/:slug/keys — new key; with `rotate`, the old one starts its 24 h overlap
export async function POST(req: Request, { params }: Ctx) {
  const p = await projectForUser((await params).slug);
  if ('status' in p) return NextResponse.json({ error: 'Not found' }, { status: p.status });
  const parsed = CreateSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (parsed.data.rotate) {
      const r = await client.query(
        `UPDATE project_keys SET retired_at = now() WHERE id = $1 AND project_id = $2 AND retired_at IS NULL RETURNING key`,
        [parsed.data.rotate, p.projectId]
      );
      if (r.rowCount === 0) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Key not found or already retired' }, { status: 404 });
      }
    }
    const key = await insertKey(client, p.projectId, parsed.data.label ?? null);
    await client.query('COMMIT');
    return NextResponse.json({ key }, { status: 201 });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('create key failed', err);
    return NextResponse.json({ error: 'Could not create key' }, { status: 500 });
  } finally {
    client.release();
  }
}
