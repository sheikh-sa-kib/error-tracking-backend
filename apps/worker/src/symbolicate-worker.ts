// ─── Symbolicate Worker ───
// Listens on the 'symbolicate' BullMQ queue and processes jobs asynchronously.

import { Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { symbolicateEvent, type SymbolicateJobData } from './symbolicate.js';

export interface SymbolicateWorkerOptions {
  redis: Redis;
  pool: Pool;
  concurrency?: number;
}

export class SymbolicateWorker {
  public readonly worker: Worker<SymbolicateJobData>;

  constructor(opts: SymbolicateWorkerOptions) {
    this.worker = new Worker<SymbolicateJobData>(
      'symbolicate',
      async (job: Job<SymbolicateJobData>) => {
        return symbolicateEvent(job.data, opts.pool);
      },
      {
        connection: opts.redis,
        concurrency: opts.concurrency ?? 5,
      }
    );

    this.worker.on('failed', (job, err) => {
      if (job) {
        console.warn(`[SymbolicateWorker] Job ${job.id} failed:`, err.message);
      }
    });
  }

  async close(): Promise<void> {
    await this.worker.close();
  }
}
