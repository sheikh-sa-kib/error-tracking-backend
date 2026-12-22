// ─── Browser Transport (T6.3, T6.6) ───
// Batching (20 events / 2s), fetch with keepalive, sendBeacon on pagehide,
// offline fallback, 401 session shutdown, 429 Retry-After, 413 no-retry.

import type { BrowserEvent, BrowserSdkOptions } from './types.js';
import { saveOfflineEvents } from './offline.js';

export class BrowserTransport {
  private endpoint: string;
  private options: BrowserSdkOptions;
  private queue: BrowserEvent[] = [];
  private flushTimer: any = null;
  private sessionDisabled = false;
  private pausedUntil = 0;
  private isSending = false;
  private onDispatched?: (event: BrowserEvent) => void;

  constructor(
    endpoint: string,
    options: BrowserSdkOptions,
    onDispatched?: (event: BrowserEvent) => void
  ) {
    this.endpoint = endpoint;
    this.options = options;
    this.onDispatched = onDispatched;

    this.setupPageHide();
  }

  enqueue(event: BrowserEvent): void {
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
        if (this.onDispatched) {
          for (const evt of batch) {
            this.onDispatched(evt);
          }
        }
        await this.sendBatch(batch);
      }
    } finally {
      this.isSending = false;
    }
  }

  private async sendBatch(batch: BrowserEvent[]): Promise<void> {
    if (batch.length === 0) return;

    const envelope = {
      sdk: {
        name: 'fingerprint.browser',
        version: '0.1.0',
      },
      sentAt: new Date().toISOString(),
      events: batch,
    };

    const payload = JSON.stringify(envelope);

    try {
      // Check if CompressionStream is available in the browser
      let body: BodyInit = payload;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };

      if (
        typeof CompressionStream !== 'undefined' &&
        typeof ReadableStream !== 'undefined' &&
        typeof Response !== 'undefined'
      ) {
        try {
          const stream = new Response(payload).body?.pipeThrough(new CompressionStream('gzip'));
          if (stream) {
            const compressedBuf = await new Response(stream).arrayBuffer();
            // Only send gzip if compression actually made it smaller
            if (compressedBuf.byteLength < payload.length) {
              body = compressedBuf;
              headers['Content-Encoding'] = 'gzip';
            }
          }
        } catch {
          // Fallback to uncompressed
        }
      }

      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers,
        body,
        keepalive: true,
      });

      if (response.status === 202) {
        // Success
        return;
      }

      if (response.status === 401) {
        // T6.6: Ingest returns 401 (key revoked) -> stop sending entirely for this session
        this.sessionDisabled = true;
        this.queue = [];
        if (this.options.debug) {
          console.warn('[Fingerprint] 401 Unauthorized: Ingest key is invalid or revoked. Session disabled.');
        }
        return;
      }

      if (response.status === 413) {
        // T6.6: Ingest returns 413 -> do not retry, payload too large. Drop payload.
        if (this.options.debug) {
          console.warn('[Fingerprint] 413 Payload Too Large: Event dropped without retry.');
        }
        return;
      }

      if (response.status === 429) {
        // T6.6: Rate limited -> respect Retry-After
        const retryAfterHeader = response.headers.get('Retry-After');
        let pauseSec = 30;
        if (retryAfterHeader) {
          const parsed = parseInt(retryAfterHeader, 10);
          if (!isNaN(parsed) && parsed > 0) {
            pauseSec = parsed;
          }
        }
        this.pausedUntil = Date.now() + pauseSec * 1000;
        if (this.options.debug) {
          console.warn(`[Fingerprint] 429 Rate Limited: Pausing sends for ${pauseSec}s.`);
        }
        // Save batch to offline storage buffer
        saveOfflineEvents(batch);
        return;
      }

      // Other 5xx or unexpected status -> offline buffer
      saveOfflineEvents(batch);
      if (this.options.debug) {
        console.warn(`[Fingerprint] Ingest returned HTTP ${response.status}. Buffered offline.`);
      }
    } catch (err) {
      // Dead DSN, network error, offline
      saveOfflineEvents(batch);
      if (this.options.debug) {
        console.warn('[Fingerprint] Failed to reach ingest endpoint. Buffered offline:', err);
      }
    }
  }

  private setupPageHide(): void {
    if (typeof window === 'undefined') return;

    const onPageHide = () => {
      if (this.sessionDisabled || this.queue.length === 0) return;

      const batch = this.queue.splice(0, this.options.batchSize ?? 20);
      const envelope = {
        sdk: {
          name: 'fingerprint.browser',
          version: '0.1.0',
        },
        sentAt: new Date().toISOString(),
        events: batch,
      };
      const payload = JSON.stringify(envelope);

      try {
        if (typeof navigator !== 'undefined' && navigator.sendBeacon) {
          const blob = new Blob([payload], { type: 'application/json' });
          const sent = navigator.sendBeacon(this.endpoint, blob);
          if (!sent) {
            saveOfflineEvents(batch);
          }
        } else {
          void fetch(this.endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payload,
            keepalive: true,
          }).catch(() => {
            saveOfflineEvents(batch);
          });
        }
      } catch {
        saveOfflineEvents(batch);
      }
    };

    try {
      window.addEventListener('pagehide', onPageHide);
      window.addEventListener('beforeunload', onPageHide);
    } catch {
      // Ignore if environment does not support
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
