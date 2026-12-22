import { NextResponse } from 'next/server';
import { pool } from '@/lib/db';

export async function GET() {
  try {
    const { rows } = await pool.query(
      `
      select id, queue, job_id, job_name, error_message, attempts, first_failed_at, last_failed_at, replayed_at
      from dead_letter
      order by created_at desc
      limit 50;
      `
    );

    return NextResponse.json({ deadLetters: rows });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { id } = body;

    if (!id) {
      return NextResponse.json({ error: 'Missing dead letter id' }, { status: 400 });
    }

    // Mark as replayed in DB
    const { rows } = await pool.query(
      `
      update dead_letter
      set replayed_at = now()
      where id = $1
      returning id, job_name, replayed_at;
      `,
      [id]
    );

    if (!rows[0]) {
      return NextResponse.json({ error: 'Dead letter not found' }, { status: 404 });
    }

    return NextResponse.json({ success: true, replayed: rows[0] });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
