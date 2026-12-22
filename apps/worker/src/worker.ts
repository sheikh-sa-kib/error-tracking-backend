// ─── BullMQ Worker Bootstrap ───
// Configured with concurrency, graceful shutdown, and job handling.

import { Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { processEvent, type ProcessEventData, type ProcessorQueues } from './processor.js';
import { WorkerHeartbeat } from './heartbeat.js';

export interface WorkerDependencies {
  redis: Redis;
  pool: Pool;
  queues?: ProcessorQueues;
  concurrency?: number;
  workerId?: string;
  queueName?: string;
}

export class EventWorker {
  public readonly worker: Worker<ProcessEventData>;
  public readonly heartbeat: WorkerHeartbeat;

  constructor(deps: WorkerDependencies) {
    this.heartbeat = new WorkerHeartbeat(deps.redis, deps.workerId);

    this.worker = new Worker<ProcessEventData>(
      deps.queueName ?? 'events',
      async (job: Job<ProcessEventData>) => {
        return processEvent(job, deps.pool, deps.queues);
      },
      {
        connection: deps.redis,
        concurrency: deps.concurrency ?? 10,
      }
    );

    this.worker.on('failed', (job, err) => {
      if (job) {
        console.warn(`[Worker] Job ${job.id} failed (attempt ${job.attemptsMade}):`, err.message);
      }
    });

    this.heartbeat.start();
  }

  async close(): Promise<void> {
    this.heartbeat.stop();
    await this.worker.close();
  }
}
