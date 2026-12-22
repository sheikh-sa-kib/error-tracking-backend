import { NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { getCurrentUser, verifySessionToken, hasProjectAccess, type SessionUser } from '@/lib/auth';

async function resolveUser(req: Request): Promise<SessionUser | null> {
  const authHeader = req.headers.get('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    return verifySessionToken(authHeader.slice(7));
  }
  return getCurrentUser();
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const { status } = body;

  if (!['unresolved', 'resolved', 'ignored', 'regressed'].includes(status)) {
    return NextResponse.json({ error: 'Invalid status' }, { status: 400 });
  }

  const resolvedAt = status === 'resolved' ? new Date().toISOString() : null;

  try {
    // 1. Fetch issue project_id first for authorization
    const issueRes = await pool.query<{ project_id: string }>(
      'SELECT project_id FROM issues WHERE id = $1 LIMIT 1',
      [id]
    );
    if (!issueRes.rows[0]) {
      return NextResponse.json({ error: 'Issue not found' }, { status: 404 });
    }

    // 2. IDOR Protection (T12.3)
    const user = await resolveUser(req);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!(await hasProjectAccess(user.id, issueRes.rows[0].project_id))) {
      return NextResponse.json(
        { error: 'Forbidden: You do not have access to this project' },
        { status: 403 }
      );
    }

    // 3. Update issue status
    const { rows } = await pool.query(
      `
      update issues
      set status = $1, resolved_at = $2
      where id = $3
      returning id, status, resolved_at;
      `,
      [status, resolvedAt, id]
    );

    return NextResponse.json({ issue: rows[0] });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  try {
    // Explicit column selection (NEVER SELECT *)
    const { rows } = await pool.query(
      `
      select
        id,
        project_id,
        fingerprint,
        title,
        culprit,
        kind,
        level,
        status,
        first_seen,
        last_seen,
        times_seen,
        users_affected,
        first_release,
        last_release,
        resolved_at,
        grouping_inputs
      from issues
      where id = $1
      limit 1;
      `,
      [id]
    );

    if (!rows[0]) {
      return NextResponse.json({ error: 'Issue not found' }, { status: 404 });
    }

    const issue = rows[0];

    // IDOR Protection (T12.3): Verify user has access to issue's project
    const user = await resolveUser(req);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!(await hasProjectAccess(user.id, issue.project_id))) {
      return NextResponse.json(
        { error: 'Forbidden: You do not have access to this project' },
        { status: 403 }
      );
    }

    return NextResponse.json({ issue });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
