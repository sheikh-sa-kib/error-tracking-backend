// ─── Alert Worker ───
// Listens on the 'alerts' BullMQ queue and executes alert evaluation and delivery.

import { Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { processAlertJob, type AlertJobData } from './alerts.js';

export interface AlertWorkerOptions {
  redis: Redis;
  pool: Pool;
  concurrency?: number;
}

export class AlertWorker {
  public readonly worker: Worker<AlertJobData>;

  constructor(opts: AlertWorkerOptions) {
    this.worker = new Worker<AlertJobData>(
      'alerts',
      async (job: Job<AlertJobData>) => {
        return processAlertJob(job.data, opts.pool);
      },
      {
        connection: opts.redis,
        concurrency: opts.concurrency ?? 5,
      }
    );

    this.worker.on('failed', (job, err) => {
      if (job) {
        console.warn(`[AlertWorker] Job ${job.id} failed:`, err.message);
      }
    });
  }

  async close(): Promise<void> {
    await this.worker.close();
  }
}
