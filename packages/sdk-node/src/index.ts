// ─── Fingerprint Node SDK ───
// Core entry point: init, captureException, captureMessage, setUser, setTag,
// addBreadcrumb, flush, close, and Express errorHandler.

import * as crypto from 'node:crypto';
import {
  parseDsn,
  parseStackTrace,
  BreadcrumbBuffer,
  type Breadcrumb,
  type StackFrame,
  type ErrorEvent,
  type Level,
} from '@fingerprint/core';

import type { NodeSdkOptions, UserContext } from './types.js';
import { NodeTransport } from './transport.js';
import { installProcessHandlers } from './handlers.js';

export * from './types.js';
export { errorHandler } from './express.js';
export { scrubRequest } from './scrub.js';

function generateUuid(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return crypto.randomBytes(16).toString('hex');
}

class NodeClient {
  private options: NodeSdkOptions;
  private transport: NodeTransport | null = null;
  private breadcrumbs: BreadcrumbBuffer;
  private user: UserContext | null = null;
  private tags: Record<string, string> = {};
  private contexts: Record<string, any> = {};
  private isCapturing = false;
  private isNoop = false;

  constructor(options: NodeSdkOptions) {
    this.options = options;
    this.breadcrumbs = new BreadcrumbBuffer(options.maxBreadcrumbs ?? 30);

    const parsedDsn = parseDsn(options.dsn);
    if (!parsedDsn) {
      this.isNoop = true;
      if (options.debug) {
        console.warn('[Fingerprint] Invalid DSN provided. Node SDK running in no-op mode.');
      }
      return;
    }

    this.transport = new NodeTransport(parsedDsn.url, options);

    installProcessHandlers(options);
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

  captureException(err: unknown, extra?: Partial<ErrorEvent>): string | null {
    if (this.isNoop || !this.transport || this.transport.isSessionDisabled()) {
      return null;
    }

    if (this.isCapturing) return null;
    this.isCapturing = true;

    try {
      const errorObj = err instanceof Error ? err : new Error(String(err));
      const type = errorObj.name || 'Error';
      const value = errorObj.message || String(err);

      // Filter internal SDK frames
      const rawFrames = errorObj.stack ? parseStackTrace(errorObj.stack) : [];
      const frames: StackFrame[] = rawFrames.filter(
        (f) =>
          !f.filename ||
          (!f.filename.includes('@fingerprint/node/src') &&
            !f.filename.includes('/packages/sdk-node/src/'))
      );

      const eventId = generateUuid();
      const event: ErrorEvent = {
        eventId,
        timestamp: new Date().toISOString(),
        level: extra?.level || 'error',
        release: this.options.release,
        environment: this.options.environment || 'production',
        exception: {
          type,
          value,
          frames,
        },
        message: value,
        user: this.user ? { ...this.user } : undefined,
        tags: { ...this.tags, ...(extra?.tags || {}) },
        contexts: {
          node: {
            version: process.version,
            platform: process.platform,
            arch: process.arch,
          },
          ...this.contexts,
          ...(extra?.contexts || {}),
        },
        breadcrumbs: this.breadcrumbs.getAll(),
        request: extra?.request,
        fingerprintOverride: extra?.fingerprintOverride,
        repeatCount: extra?.repeatCount ?? 1,
      };

      let finalEvent: ErrorEvent | null = event;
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
        console.error('[Fingerprint] Failed to capture exception:', sdkErr);
      }
      return null;
    } finally {
      this.isCapturing = false;
    }
  }

  captureMessage(
    message: string,
    level: Level = 'info',
    extra?: Partial<ErrorEvent>
  ): string | null {
    if (this.isNoop || !this.transport || this.transport.isSessionDisabled()) {
      return null;
    }

    if (this.isCapturing) return null;
    this.isCapturing = true;

    try {
      const eventId = generateUuid();
      const event: ErrorEvent = {
        eventId,
        timestamp: new Date().toISOString(),
        level,
        release: this.options.release,
        environment: this.options.environment || 'production',
        message,
        user: this.user ? { ...this.user } : undefined,
        tags: { ...this.tags, ...(extra?.tags || {}) },
        contexts: {
          node: {
            version: process.version,
            platform: process.platform,
            arch: process.arch,
          },
          ...this.contexts,
          ...(extra?.contexts || {}),
        },
        breadcrumbs: this.breadcrumbs.getAll(),
        request: extra?.request,
        fingerprintOverride: extra?.fingerprintOverride,
        repeatCount: 1,
      };

      let finalEvent: ErrorEvent | null = event;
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
    } catch {
      // Safe guard
    }
  }
}

let globalClient: NodeClient | null = null;

export function init(options: NodeSdkOptions): void {
  try {
    if (globalClient) return; // Idempotent
    globalClient = new NodeClient(options);
  } catch (err) {
    if (options?.debug) {
      console.warn('[Fingerprint] Failed to initialize Node SDK:', err);
    }
  }
}

export function captureException(err: unknown, extra?: Partial<ErrorEvent>): string | null {
  return globalClient?.captureException(err, extra) ?? null;
}

export function captureMessage(
  message: string,
  level?: Level,
  extra?: Partial<ErrorEvent>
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
