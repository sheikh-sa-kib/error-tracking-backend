// ─── Node Transport ───
// HTTP batching transport for Node.js using native fetch.
// 20 events / 2s, bounded flush, status code handling.

import type { ErrorEvent } from '@fingerprint/core';
import type { NodeSdkOptions } from './types.js';

export class NodeTransport {
  private endpoint: string;
  private options: NodeSdkOptions;
  private queue: ErrorEvent[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private sessionDisabled = false;
  private pausedUntil = 0;
  private isSending = false;

  constructor(endpoint: string, options: NodeSdkOptions) {
    this.endpoint = endpoint;
    this.options = options;
  }

  enqueue(event: ErrorEvent): void {
    if (this.sessionDisabled) return;

    this.queue.push(event);

    const batchSize = this.options.batchSize ?? 20;
    if (this.queue.length >= batchSize) {
      void this.flush();
    } else if (!this.flushTimer) {
      const interval = this.options.flushIntervalMs ?? 2000;
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        void this.flush();
      }, interval);
      // Unref timer so it does not keep process alive
      this.flushTimer.unref();
    }
  }

  async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    if (this.sessionDisabled || this.queue.length === 0 || this.isSending) {
      return;
    }

    if (Date.now() < this.pausedUntil) {
      return;
    }

    this.isSending = true;

    try {
      const batchSize = this.options.batchSize ?? 20;
      while (this.queue.length > 0 && !this.sessionDisabled && Date.now() >= this.pausedUntil) {
        const batch = this.queue.splice(0, batchSize);
        await this.sendBatch(batch);
      }
    } finally {
      this.isSending = false;
    }
  }

  private async sendBatch(batch: ErrorEvent[]): Promise<void> {
    if (batch.length === 0) return;

    const envelope = {
      sdk: {
        name: 'fingerprint.node',
        version: '0.1.0',
      },
      sentAt: new Date().toISOString(),
      events: batch,
    };

    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(envelope),
      });

      if (response.status === 202) {
        return;
      }

      if (response.status === 401) {
        this.sessionDisabled = true;
        this.queue = [];
        if (this.options.debug) {
          console.warn('[Fingerprint] 401 Unauthorized: Ingest key invalid. Node SDK session disabled.');
        }
        return;
      }

      if (response.status === 413) {
        if (this.options.debug) {
          console.warn('[Fingerprint] 413 Payload Too Large: Event dropped without retry.');
        }
        return;
      }

      if (response.status === 429) {
        const retryAfter = response.headers.get('Retry-After');
        let pauseSec = 30;
        if (retryAfter) {
          const parsed = parseInt(retryAfter, 10);
          if (!isNaN(parsed) && parsed > 0) {
            pauseSec = parsed;
          }
        }
        this.pausedUntil = Date.now() + pauseSec * 1000;
        return;
      }
    } catch (err) {
      if (this.options.debug) {
        console.warn('[Fingerprint] Node transport failed to reach ingest endpoint:', err);
      }
    }
  }

  isSessionDisabled(): boolean {
    return this.sessionDisabled;
  }

  destroy(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.queue = [];
  }
}
