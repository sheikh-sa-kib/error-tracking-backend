// ─── Worker Heartbeat ───
// Periodically writes worker heartbeat into Redis every 5s with 10s TTL.

import type { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';

export class WorkerHeartbeat {
  private timer: NodeJS.Timeout | null = null;
  public readonly workerId: string;

  constructor(private redis: Redis, workerId?: string) {
    this.workerId = workerId ?? `worker_${randomUUID().slice(0, 8)}`;
  }

  start(intervalMs: number = 5000): void {
    this.pulse();
    this.timer = setInterval(() => {
      this.pulse();
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async pulse(): Promise<void> {
    try {
      const key = `fp:worker:heartbeat:${this.workerId}`;
      await this.redis.set(
        key,
        JSON.stringify({
          workerId: this.workerId,
          timestamp: new Date().toISOString(),
          pid: process.pid,
        }),
        'EX',
        10
      );
    } catch (err) {
      console.error('[Heartbeat] Failed to pulse heartbeat to Redis:', err);
    }
  }
}
