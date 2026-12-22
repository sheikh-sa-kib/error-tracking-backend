import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { processEvent } from '../src/processor.js';
import { config } from '../src/config.js';

describe('F2 Full Scale Dedup Test (10,000 events)', () => {
  let pool: pg.Pool;
  let testProjectId: string;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20 });
    const res = await pool.query<{ id: string }>(
      `SELECT id FROM projects WHERE slug = 'acme-web' LIMIT 1`
    );
    testProjectId = res.rows[0]!.id;
  });

  afterAll(async () => {
    await pool.end();
  });

  it(
    'F2: 10,000 identical events → 1 issue, times_seen = 10000',
    async () => {
      const uniqueTag = Math.random().toString(36).slice(2);
      const uniqueTitle = `F2 Full 10k: Crash ${uniqueTag}`;
      const baseEvent = {
        level: 'error',
        exception: {
          type: 'TypeError',
          value: uniqueTitle,
          frames: [
            {
              filename: 'src/components/Checkout.tsx',
              function: `submitPayment_${uniqueTag}`,
              lineno: 104,
              colno: 16,
              inApp: true,
            },
          ],
        },
      };

      const TOTAL = 10000;
      const BATCH_SIZE = 100;
      const now = new Date();
      let issueId: string | null = null;

      const startTime = Date.now();

      for (let i = 0; i < TOTAL; i += BATCH_SIZE) {
        const batch = Array.from({ length: BATCH_SIZE }, () => ({
          data: {
            projectId: testProjectId,
            event: {
              ...baseEvent,
              eventId: crypto.randomUUID(),
              timestamp: now.toISOString(),
            },
            receivedAt: now.toISOString(),
          },
        }));

        const results = await Promise.all(
          batch.map((job: any) => processEvent(job, pool))
        );

        if (!issueId) {
          issueId = results[0]!.issueId;
        }
      }

      const durationMs = Date.now() - startTime;
      const eventsPerSec = (TOTAL / (durationMs / 1000)).toFixed(1);

      console.log(`\n─── F2 10k Results ───`);
      console.log(`Drained: ${TOTAL} events`);
      console.log(`Duration: ${(durationMs / 1000).toFixed(2)}s (${eventsPerSec} events/sec)`);

      const { rows } = await pool.query<{ count: string; times_seen: string | number }>(
        `SELECT count(*) as count, max(times_seen) as times_seen FROM issues WHERE id = $1`,
        [issueId]
      );

      console.log(`Issue ID: ${issueId}`);
      console.log(`times_seen: ${rows[0]?.times_seen}`);
      console.log(`──────────────────────\n`);

      expect(Number(rows[0]?.count)).toBe(1);
      expect(Number(rows[0]?.times_seen)).toBe(TOTAL);
    },
    60000
  );
});
