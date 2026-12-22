// ─── Alert Rules Item Route ───
// PATCH /api/alerts/rules/:id
// DELETE /api/alerts/rules/:id

import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { getCurrentUser, hasProjectAccess } from '@/lib/auth';

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    // Only rules of projects this user belongs to (404, not 403: don't confirm other rules exist)
    const owner = await pool.query<{ project_id: string }>('SELECT project_id FROM alert_rules WHERE id = $1', [id]);
    if (!owner.rows[0] || !(await hasProjectAccess(user.id, owner.rows[0].project_id))) {
      return NextResponse.json({ error: 'Rule not found' }, { status: 404 });
    }
    const body = await req.json();

    const allowedFields = [
      'name',
      'min_level',
      'cooldown_minutes',
      'webhook_url',
      'enabled',
      'threshold_count',
      'threshold_window_minutes',
    ];

    const updates: string[] = [];
    const values: any[] = [];
    let idx = 1;

    for (const field of allowedFields) {
      if (body[field] !== undefined) {
        updates.push(`${field} = $${idx++}`);
        values.push(body[field]);
      }
    }

    if (updates.length === 0) {
      return NextResponse.json({ error: 'No fields to update' }, { status: 400 });
    }

    values.push(id);
    const sql = `UPDATE alert_rules SET ${updates.join(', ')} WHERE id = $${idx} RETURNING *`;
    const { rows } = await pool.query(sql, values);

    if (rows.length === 0) {
      return NextResponse.json({ error: 'Rule not found' }, { status: 404 });
    }

    return NextResponse.json({ rule: rows[0] });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    // Only rules of projects this user belongs to (404, not 403: don't confirm other rules exist)
    const owner = await pool.query<{ project_id: string }>('SELECT project_id FROM alert_rules WHERE id = $1', [id]);
    if (!owner.rows[0] || !(await hasProjectAccess(user.id, owner.rows[0].project_id))) {
      return NextResponse.json({ error: 'Rule not found' }, { status: 404 });
    }
    const { rowCount } = await pool.query('DELETE FROM alert_rules WHERE id = $1', [id]);

    if (rowCount === 0) {
      return NextResponse.json({ error: 'Rule not found' }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
