import { NextResponse } from 'next/server';
import { z } from 'zod';
import { pool } from '@/lib/db';
import { getCurrentUser } from '@/lib/auth';
import { insertKey } from '@/lib/projects';

// GET /api/projects — projects the signed-in user owns or belongs to
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { rows } = await pool.query(
    `SELECT DISTINCT p.id, p.slug, p.name, p.platform, p.created_at
       FROM projects p LEFT JOIN project_members pm ON pm.project_id = p.id
      WHERE p.created_by = $1 OR pm.user_id = $1
      ORDER BY p.created_at`,
    [user.id]
  );
  return NextResponse.json({ projects: rows });
}

const CreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/, 'lowercase letters, digits and dashes, 3–40 chars'),
  platform: z.enum(['javascript', 'node', 'other']).default('javascript'),
});

// POST /api/projects — create a project, make the caller its owner, issue its first ingest key
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const parsed = CreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO projects (slug, name, platform, created_by) VALUES ($1, $2, $3, $4)
       RETURNING id, slug, name, platform, created_at`,
      [parsed.data.slug, parsed.data.name, parsed.data.platform, user.id]
    );
    const project = rows[0];
    await client.query(`INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'owner')`, [project.id, user.id]);
    const key = await insertKey(client, project.id, 'default');
    await client.query('COMMIT');
    return NextResponse.json({ project, key }, { status: 201 });
  } catch (err: unknown) {
    await client.query('ROLLBACK');
    if ((err as { code?: string }).code === '23505') {
      return NextResponse.json({ error: 'That slug is taken' }, { status: 409 });
    }
    console.error('create project failed', err);
    return NextResponse.json({ error: 'Could not create project' }, { status: 500 });
  } finally {
    client.release();
  }
}
