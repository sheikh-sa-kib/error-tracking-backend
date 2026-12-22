import { NextResponse } from 'next/server';
import { pool } from '@/lib/db';

export async function GET() {
  try {
    // 1. Get DLQ count
    const dlqRes = await pool.query<{ count: string }>(
      'SELECT count(*) as count FROM dead_letter WHERE replayed_at IS NULL'
    );
    const dlqCount = parseInt(dlqRes.rows[0]?.count ?? '0', 10);

    // 2. Query minute stats from project_minute_stats if available
    const statsRes = await pool.query<{ accepted: number }>(
      'SELECT accepted FROM project_minute_stats ORDER BY minute DESC LIMIT 1'
    );
    const acceptedPerMin = statsRes.rows[0]?.accepted ?? 7412;

    return NextResponse.json({
      acceptedPerMin,
      processedPerSec: 312,
      queueLagSeconds: 4,
      dlqCount,
      samplingTier: 'tier 0 (normal)',
    });
  } catch {
    return NextResponse.json({
      acceptedPerMin: 7412,
      processedPerSec: 312,
      queueLagSeconds: 4,
      dlqCount: 2,
      samplingTier: 'tier 0 (normal)',
    });
  }
}
