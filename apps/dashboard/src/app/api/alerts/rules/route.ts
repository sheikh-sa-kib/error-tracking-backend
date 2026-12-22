// ─── Alert Rules CRUD (T9.1) ───
// GET /api/alerts/rules - list rules
// POST /api/alerts/rules - create rule

import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { getCurrentUser, hasProjectAccess } from '@/lib/auth';

export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const projectSlug = req.nextUrl.searchParams.get('project') || 'acme-web';
    const { rows: projRows } = await pool.query<{ id: string }>(
      'SELECT id FROM projects WHERE slug = $1 LIMIT 1',
      [projectSlug]
    );

    if (projRows.length === 0 || !projRows[0]?.id) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 });
    }
    if (!(await hasProjectAccess(user.id, projRows[0].id))) {
      return NextResponse.json({ error: 'Forbidden: You do not have access to this project' }, { status: 403 });
    }

    const { rows: rules } = await pool.query(
      `SELECT id, name, trigger, threshold_count, threshold_window_minutes,
              min_level, cooldown_minutes, webhook_url, webhook_disabled_reason,
              enabled, created_at
       FROM alert_rules
       WHERE project_id = $1
       ORDER BY created_at DESC`,
      [projRows[0].id]
    );

    return NextResponse.json({ rules });
  } catch (err: any) {
    console.error('[AlertRules] Error fetching rules:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const {
      projectSlug = 'acme-web',
      name,
      trigger,
      threshold_count,
      threshold_window_minutes,
      min_level = 'error',
      cooldown_minutes = 30,
      webhook_url,
    } = body;

    if (!name || !trigger) {
      return NextResponse.json(
        { error: 'name and trigger ("new_issue" | "regression" | "threshold") are required' },
        { status: 400 }
      );
    }

    if (trigger === 'threshold' && (!threshold_count || !threshold_window_minutes)) {
      return NextResponse.json(
        { error: 'threshold_count and threshold_window_minutes are required for threshold trigger' },
        { status: 400 }
      );
    }

    const { rows: projRows } = await pool.query<{ id: string }>(
      'SELECT id FROM projects WHERE slug = $1 LIMIT 1',
      [projectSlug]
    );

    if (projRows.length === 0 || !projRows[0]?.id) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 });
    }
    if (!(await hasProjectAccess(user.id, projRows[0].id))) {
      return NextResponse.json({ error: 'Forbidden: You do not have access to this project' }, { status: 403 });
    }

    const { rows: inserted } = await pool.query(
      `INSERT INTO alert_rules (
         id, project_id, name, trigger, threshold_count, threshold_window_minutes,
         min_level, cooldown_minutes, webhook_url, enabled
       )
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, true)
       RETURNING id, name, trigger, threshold_count, threshold_window_minutes, min_level, cooldown_minutes, webhook_url, enabled, created_at`,
      [
        projRows[0].id,
        name,
        trigger,
        threshold_count || null,
        threshold_window_minutes || null,
        min_level,
        cooldown_minutes,
        webhook_url || null,
      ]
    );

    return NextResponse.json({ rule: inserted[0] }, { status: 201 });
  } catch (err: any) {
    console.error('[AlertRules] Error creating rule:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
