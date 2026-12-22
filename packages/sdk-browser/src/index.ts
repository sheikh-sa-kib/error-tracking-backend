// ─── Fingerprint Browser SDK ───
// Core entry point: init, captureException, captureMessage, setUser, setTag,
// addBreadcrumb, flush, close.

import {
  parseDsn,
  parseStackTrace,
  BreadcrumbBuffer,
  type Breadcrumb,
  type StackFrame,
} from '@fingerprint/core';

import type { BrowserEvent, BrowserSdkOptions, UserContext } from './types.js';
import { SourceDedup } from './dedup.js';
import { loadAndClearOfflineEvents } from './offline.js';
import { BrowserTransport } from './transport.js';
import { installHandlers } from './handlers.js';

export * from './types.js';

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

class BrowserClient {
  private options: BrowserSdkOptions;
  private transport: BrowserTransport | null = null;
  private dedup = new SourceDedup(5000);
  private breadcrumbs: BreadcrumbBuffer;
  private user: UserContext | null = null;
  private tags: Record<string, string> = {};
  private contexts: Record<string, any> = {};
  private isCapturing = false;
  private isNoop = false;

  constructor(options: BrowserSdkOptions) {
    this.options = options;
    this.breadcrumbs = new BreadcrumbBuffer(options.maxBreadcrumbs ?? 30);

    const parsedDsn = parseDsn(options.dsn);
    if (!parsedDsn) {
      this.isNoop = true;
      if (options.debug) {
        console.warn('[Fingerprint] Invalid DSN provided. SDK running in no-op mode.');
      }
      return;
    }

    this.transport = new BrowserTransport(
      parsedDsn.url,
      options,
      (evt) => this.dedup.onDispatched(evt)
    );

    // Flush any previously buffered offline events
    try {
      const offline = loadAndClearOfflineEvents();
      if (offline.events.length > 0 && this.transport) {
        for (const evt of offline.events) {
          this.transport.enqueue(evt);
        }
      }
    } catch {
      // Safe guard
    }

    // Install instrumentation handlers
    installHandlers(options, parsedDsn.url);
  }

  setUser(user: UserContext | null): void {
    try {
      this.user = user;
    } catch {
      // Safe guard
    }
  }

  setTag(key: string, value: string): void {
    try {
      this.tags[key] = value;
    } catch {
      // Safe guard
    }
  }

  setContext(key: string, context: Record<string, any>): void {
    try {
      this.contexts[key] = context;
    } catch {
      // Safe guard
    }
  }

  addBreadcrumb(breadcrumb: Breadcrumb): void {
    try {
      this.breadcrumbs.add({
        ...breadcrumb,
        ts: breadcrumb.ts || new Date().toISOString(),
      });
    } catch {
      // Safe guard
    }
  }

  captureException(err: unknown, extra?: Partial<BrowserEvent>): string | null {
    if (this.isNoop || !this.transport || this.transport.isSessionDisabled()) {
      return null;
    }

    if (this.isCapturing) return null; // Recursion guard
    this.isCapturing = true;

    try {
      const errorObj = err instanceof Error ? err : new Error(String(err));
      const type = errorObj.name || 'Error';
      const value = errorObj.message || String(err);

      // Parse stacktrace and exclude SDK internal frames
      const rawFrames = errorObj.stack ? parseStackTrace(errorObj.stack) : [];
      const frames: StackFrame[] = rawFrames.filter(
        (f) =>
          !f.filename ||
          (!f.filename.includes('@fingerprint/browser/src') &&
            !f.filename.includes('/packages/sdk-browser/src/'))
      );

      const eventId = generateUuid();
      const event: BrowserEvent = {
        eventId,
        timestamp: new Date().toISOString(),
        level: extra?.level || 'error',
        release: this.options.release || null,
        environment: this.options.environment || 'production',
        exception: {
          type,
          value,
          frames,
        },
        message: value,
        user: this.user ? { ...this.user } : null,
        tags: { ...this.tags, ...(extra?.tags || {}) },
        contexts: {
          browser: {
            url: typeof window !== 'undefined' ? window.location.href : undefined,
            userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
            language: typeof navigator !== 'undefined' ? navigator.language : undefined,
          },
          ...this.contexts,
          ...(extra?.contexts || {}),
        },
        breadcrumbs: this.breadcrumbs.getAll(),
        ...extra,
      };

      // T6.5: Source-side dedup check
      const dedupResult = this.dedup.check(event);
      if (dedupResult.deduplicated) {
        // Event was de-duplicated within 5s window and repeat count updated
        return eventId;
      }

      // T6.7: beforeSend hook wrapped in try/catch
      let finalEvent: BrowserEvent | null = event;
      if (typeof this.options.beforeSend === 'function') {
        try {
          finalEvent = this.options.beforeSend(event);
        } catch (hookErr) {
          if (this.options.debug) {
            console.error('[Fingerprint] Error in beforeSend hook:', hookErr);
          }
          // Don't crash SDK, send unmodified event
          finalEvent = event;
        }
      }

      if (!finalEvent) {
        // Dropped by beforeSend
        return null;
      }

      this.transport.enqueue(finalEvent);
      return eventId;
    } catch (sdkErr) {
      if (this.options.debug) {
        console.error('[Fingerprint] Failed to capture exception:', sdkErr);
      }
      return null;
    } finally {
      this.isCapturing = false;
    }
  }

  captureMessage(
    message: string,
    level: BrowserEvent['level'] = 'info',
    extra?: Partial<BrowserEvent>
  ): string | null {
    if (this.isNoop || !this.transport || this.transport.isSessionDisabled()) {
      return null;
    }

    if (this.isCapturing) return null;
    this.isCapturing = true;

    try {
      const eventId = generateUuid();
      const event: BrowserEvent = {
        eventId,
        timestamp: new Date().toISOString(),
        level,
        release: this.options.release || null,
        environment: this.options.environment || 'production',
        message,
        user: this.user ? { ...this.user } : null,
        tags: { ...this.tags, ...(extra?.tags || {}) },
        contexts: {
          browser: {
            url: typeof window !== 'undefined' ? window.location.href : undefined,
            userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
          },
          ...this.contexts,
          ...(extra?.contexts || {}),
        },
        breadcrumbs: this.breadcrumbs.getAll(),
        ...extra,
      };

      const dedupResult = this.dedup.check(event);
      if (dedupResult.deduplicated) {
        return eventId;
      }

      let finalEvent: BrowserEvent | null = event;
      if (typeof this.options.beforeSend === 'function') {
        try {
          finalEvent = this.options.beforeSend(event);
        } catch (hookErr) {
          if (this.options.debug) {
            console.error('[Fingerprint] Error in beforeSend hook:', hookErr);
          }
          finalEvent = event;
        }
      }

      if (!finalEvent) return null;

      this.transport.enqueue(finalEvent);
      return eventId;
    } catch (sdkErr) {
      if (this.options.debug) {
        console.error('[Fingerprint] Failed to capture message:', sdkErr);
      }
      return null;
    } finally {
      this.isCapturing = false;
    }
  }

  async flush(timeoutMs = 2000): Promise<void> {
    if (!this.transport) return;
    try {
      const flushPromise = this.transport.flush();
      if (timeoutMs > 0) {
        await Promise.race([
          flushPromise,
          new Promise((resolve) => setTimeout(resolve, timeoutMs)),
        ]);
      } else {
        await flushPromise;
      }
    } catch {
      // Safe guard
    }
  }

  async close(): Promise<void> {
    try {
      await this.flush(2000);
      this.transport?.destroy();
      this.dedup.clear();
    } catch {
      // Safe guard
    }
  }
}

// Global singleton instance
let globalClient: BrowserClient | null = null;

export function init(options: BrowserSdkOptions): void {
  try {
    if (globalClient) {
      // Idempotent: already initialized
      return;
    }
    globalClient = new BrowserClient(options);
  } catch (err) {
    if (options?.debug) {
      console.warn('[Fingerprint] Failed to initialize SDK:', err);
    }
  }
}

export function captureException(err: unknown, extra?: Partial<BrowserEvent>): string | null {
  return globalClient?.captureException(err, extra) ?? null;
}

export function captureMessage(
  message: string,
  level?: BrowserEvent['level'],
  extra?: Partial<BrowserEvent>
): string | null {
  return globalClient?.captureMessage(message, level, extra) ?? null;
}

export function setUser(user: UserContext | null): void {
  globalClient?.setUser(user);
}

export function setTag(key: string, value: string): void {
  globalClient?.setTag(key, value);
}

export function setContext(key: string, context: Record<string, any>): void {
  globalClient?.setContext(key, context);
}

export function addBreadcrumb(breadcrumb: Breadcrumb): void {
  globalClient?.addBreadcrumb(breadcrumb);
}

export function flush(timeoutMs?: number): Promise<void> {
  return globalClient?.flush(timeoutMs) ?? Promise.resolve();
}

export function close(): Promise<void> {
  const client = globalClient;
  globalClient = null;
  return client?.close() ?? Promise.resolve();
}
