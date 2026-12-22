import { NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { forgetKey, projectForUser } from '@/lib/projects';

type Ctx = { params: Promise<{ slug: string; id: string }> };

// DELETE /api/projects/:slug/keys/:id — revoke NOW (a leaked key), no 24 h overlap
export async function DELETE(_req: Request, { params }: Ctx) {
  const { slug, id } = await params;
  const p = await projectForUser(slug);
  if ('status' in p) return NextResponse.json({ error: 'Not found' }, { status: p.status });
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  // Backdating retired_at past the 24 h window makes resolveProject reject it immediately
  const { rows } = await pool.query<{ key: string }>(
    `UPDATE project_keys SET retired_at = now() - interval '25 hours'
      WHERE id = $1 AND project_id = $2 RETURNING key`,
    [id, p.projectId]
  );
  if (!rows[0]) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  await forgetKey(rows[0].key);
  return new NextResponse(null, { status: 204 });
}
