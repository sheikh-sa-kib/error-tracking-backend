// ─── Dead Letter Queue (DLQ) Manager ───
// Listens to failed events via QueueEvents, records into dead_letter table,
// and provides replay functionality (T4.6).

import { QueueEvents, Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';

export class DlqManager {
  private queueEvents: QueueEvents;

  constructor(
    private redis: Redis,
    private pool: Pool,
    private queueName: string = 'events'
  ) {
    this.queueEvents = new QueueEvents(this.queueName, { connection: this.redis });
  }

  start(queue: Queue): void {
    this.queueEvents.on('failed', async ({ jobId, failedReason }) => {
      try {
        const job = await queue.getJob(jobId);
        if (!job) return;

        const now = new Date();
        await this.pool.query(
          `
          insert into dead_letter (
            queue, job_id, job_name, payload, error_message, error_stack,
            attempts, first_failed_at, last_failed_at
          )
          values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $8)
          on conflict (queue, job_id) do update
            set error_message = excluded.error_message,
                error_stack = excluded.error_stack,
                attempts = excluded.attempts,
                last_failed_at = excluded.last_failed_at;
          `,
          [
            this.queueName,
            job.id,
            job.name,
            JSON.stringify(job.data),
            failedReason,
            job.stacktrace?.join('\n') ?? null,
            job.attemptsMade,
            now.toISOString(),
          ]
        );
      } catch (err) {
        console.error('[DLQ] Failed to write dead letter entry:', err);
      }
    });
  }

  async close(): Promise<void> {
    await this.queueEvents.close();
  }
}

export async function replayDeadLetter(
  pool: Pool,
  dlqId: string,
  queue: Queue,
  replayedBy?: string
): Promise<{ success: boolean; newJobId: string }> {
  const { rows } = await pool.query<{
    id: string;
    queue: string;
    job_name: string;
    payload: any;
  }>(
    'SELECT id, queue, job_name, payload FROM dead_letter WHERE id = $1 AND replayed_at IS NULL',
    [dlqId]
  );

  if (!rows[0]) {
    throw new Error(`Dead letter record ${dlqId} not found or already replayed.`);
  }

  const record = rows[0];
  const newJobId = `replay_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  // Re-enqueue with fresh jobId
  await queue.add(record.job_name, record.payload, {
    jobId: newJobId,
    attempts: 5,
  });

  // Mark replayed in DB
  await pool.query(
    `
    UPDATE dead_letter
    SET replayed_at = now(), replayed_by = $1
    WHERE id = $2;
    `,
    [replayedBy ?? null, dlqId]
  );

  return { success: true, newJobId };
}
