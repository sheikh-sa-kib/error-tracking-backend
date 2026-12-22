import { NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { getCurrentUser, hasProjectAccess } from '@/lib/auth';

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const projectSlug = searchParams.get('project') || 'acme-web';
  const statusFilter = searchParams.get('status'); // e.g. 'unresolved,regressed'
  const levelFilter = searchParams.get('level');
  const query = searchParams.get('q');
  const environment = searchParams.get('environment');

  try {
    // Authenticate before touching the project table, so unknown slugs don't leak
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // 1. Resolve project ID
    const projRes = await pool.query<{ id: string }>(
      'SELECT id FROM projects WHERE slug = $1 LIMIT 1',
      [projectSlug]
    );
    if (!projRes.rows[0]) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 });
    }
    const projectId = projRes.rows[0].id;

    if (!(await hasProjectAccess(user.id, projectId))) {
      return NextResponse.json({ error: 'Forbidden: You do not have access to this project' }, { status: 403 });
    }

    // 2. Query issues with lateral join for sparkline hourly buckets (Schema §4.1)
    const statuses = statusFilter && statusFilter !== 'all' ? statusFilter.split(',') : null; // 'all' = no filter (flood page sends it)
    const levels = levelFilter ? levelFilter.split(',') : null;

    const sql = `
      select
        i.id,
        i.fingerprint,
        i.title,
        i.culprit,
        i.kind,
        i.level,
        i.status,
        i.first_seen,
        i.last_seen,
        i.times_seen,
        i.users_affected,
        i.first_release,
        i.last_release,
        i.grouping_inputs,
        coalesce(h.buckets, '[]'::json) as hourly_buckets
      from issues i
      left join lateral (
        select json_agg(json_build_object('h', hour, 'c', count) order by hour) as buckets
        from issue_hourly
        where issue_id = i.id and hour >= date_trunc('hour', now()) - interval '23 hours'
      ) h on true
      where i.project_id = $1
        and ($2::text[] is null or i.status = any($2::text[]))
        and ($3::text[] is null or i.level = any($3::text[]))
        and ($4::text is null or i.title ilike '%' || $4 || '%')
        -- shortcut: EXISTS walks events_issue_idx per issue (fine at demo scale); keep an
        -- issues.environments array updated by the worker if this shows up in EXPLAIN.
        and ($5::text is null or exists (
          select 1 from events e
          where e.issue_id = i.id and e.environment = $5
            and e.received_at > now() - make_interval(days => 90)
        ))
      order by i.last_seen desc, i.id desc
      limit 50;
    `;

    const { rows } = await pool.query(sql, [projectId, statuses, levels, query || null, environment || null]);

    return NextResponse.json({ issues: rows });
  } catch (err: any) {
    console.error('Failed to query issues:', err);
    return NextResponse.json({ error: 'Failed to load issues' }, { status: 500 });
  }
}
