// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  init,
  captureException,
  captureMessage,
  setUser,
  setTag,
  setContext,
  addBreadcrumb,
  flush,
  close,
} from '../src/index.js';
import { resetHandlersForTesting } from '../src/handlers.js';
import { saveOfflineEvents, loadAndClearOfflineEvents } from '../src/offline.js';
import type { BrowserEvent } from '../src/types.js';
import * as zlib from 'node:zlib';

function parseBody(rawBody: unknown): any {
  if (!rawBody) return null;
  if (typeof rawBody === 'string') return JSON.parse(rawBody);
  if (rawBody instanceof ArrayBuffer || rawBody instanceof Uint8Array) {
    const buf = Buffer.from(rawBody);
    try {
      const unzipped = zlib.gunzipSync(buf);
      return JSON.parse(unzipped.toString('utf-8'));
    } catch {
      return JSON.parse(buf.toString('utf-8'));
    }
  }
  return null;
}

describe('@fingerprint/browser', () => {
  const DSN = 'http://localhost:4200/ingest/fp_live_test_key_123';

  beforeEach(() => {
    localStorage.clear();
    resetHandlersForTesting();
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    await close();
  });

  describe('T6.1 & T6.6: Initialization & Safety', () => {
    it('initializes and handles invalid DSN gracefully without throwing', () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      init({ dsn: 'not-a-valid-url', debug: true });

      const id = captureException(new Error('Boom'));
      expect(id).toBeNull();
      expect(consoleSpy).toHaveBeenCalled();
    });

    it('captures exception and generates valid eventId', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: 1 }), { status: 202 })
      );

      init({ dsn: DSN, release: 'web@1.0.0', environment: 'production' });
      setUser({ id: 'usr_42', email: 'alice@example.com' });
      setTag('feature', 'checkout');
      setContext('cart', { items: 3, total: 99.99 });
      addBreadcrumb({ category: 'ui.click', message: 'Clicked checkout button' });

      const id = captureException(new Error('Payment failed'));
      expect(id).toBeDefined();
      expect(typeof id).toBe('string');

      await flush();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const callArgs = fetchSpy.mock.calls[0];
      expect(callArgs[0]).toBe(DSN);
      const body = parseBody(callArgs[1]?.body);
      expect(body.sdk.name).toBe('fingerprint.browser');
      expect(body.events).toHaveLength(1);

      const event = body.events[0];
      expect(event.eventId).toBe(id);
      expect(event.level).toBe('error');
      expect(event.release).toBe('web@1.0.0');
      expect(event.environment).toBe('production');
      expect(event.exception.type).toBe('Error');
      expect(event.exception.value).toBe('Payment failed');
      expect(event.user.id).toBe('usr_42');
      expect(event.tags.feature).toBe('checkout');
      expect(event.contexts.cart.total).toBe(99.99);
      expect(event.breadcrumbs.length).toBeGreaterThanOrEqual(1);
      expect(event.breadcrumbs[0].message).toBe('Clicked checkout button');
    });

    it('captures message with custom level', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: 1 }), { status: 202 })
      );

      init({ dsn: DSN });
      const id = captureMessage('Something strange happened', 'warning');
      expect(id).toBeDefined();

      await flush();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const body = parseBody(fetchSpy.mock.calls[0][1]?.body);
      expect(body.events[0].message).toBe('Something strange happened');
      expect(body.events[0].level).toBe('warning');
    });
  });

  describe('T6.2: Handlers & Idempotency', () => {
    it('double init does not double-report uncaught errors', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: 1 }), { status: 202 })
      );

      // Calling init twice
      init({ dsn: DSN });
      init({ dsn: DSN });

      // Trigger window.onerror
      const error = new Error('Global crash');
      if (typeof window.onerror === 'function') {
        window.onerror('Global crash', 'app.js', 10, 5, error);
      }

      await flush();

      // Should only send 1 event
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const body = parseBody(fetchSpy.mock.calls[0][1]?.body);
      expect(body.events).toHaveLength(1);
      expect(body.events[0].exception.value).toBe('Global crash');
    });

    it('captures unhandled promise rejections', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: 1 }), { status: 202 })
      );

      init({ dsn: DSN });

      const rejectionEvent = new Event('unhandledrejection') as any;
      rejectionEvent.reason = new Error('Async network drop');
      window.dispatchEvent(rejectionEvent);

      await flush();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const body = parseBody(fetchSpy.mock.calls[0][1]?.body);
      expect(body.events[0].exception.value).toBe('Async network drop');
    });
  });

  describe('T6.5: Source-Side De-duplication', () => {
    it('deduplicates a 10,000-error loop into exactly ONE event with repeat_count = 10000', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: 1 }), { status: 202 })
      );

      init({ dsn: DSN, flushIntervalMs: 10000 }); // prevent timer flush mid-loop

      const err = new Error('Connection timeout in tight loop');
      // Fix stack so top frame is identical across iterations
      err.stack = 'Error: Connection timeout in tight loop\n    at fetchData (http://localhost/app.js:42:10)';

      // Throw 10,000 times in a loop
      for (let i = 0; i < 10000; i++) {
        captureException(err);
      }

      await flush();

      // Exactly ONE request made to the server
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const body = parseBody(fetchSpy.mock.calls[0][1]?.body);
      expect(body.events).toHaveLength(1);
      expect(body.events[0].repeat_count).toBe(10000);
      expect(body.events[0].exception.value).toBe('Connection timeout in tight loop');
    });

    it('does not deduplicate different errors', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: 1 }), { status: 202 })
      );

      init({ dsn: DSN });

      captureException(new Error('Error A'));
      captureException(new Error('Error B'));

      await flush();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const body = parseBody(fetchSpy.mock.calls[0][1]?.body);
      expect(body.events).toHaveLength(2);
      expect(body.events[0].exception.value).toBe('Error A');
      expect(body.events[1].exception.value).toBe('Error B');
    });
  });

  describe('T6.7: beforeSend Hook', () => {
    it('allows scrubbing or modifying the event', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: 1 }), { status: 202 })
      );

      init({
        dsn: DSN,
        beforeSend: (event) => {
          if (event.tags) {
            event.tags.scrubbed = 'true';
          }
          return event;
        },
      });

      captureException(new Error('Sensitive error'));
      await flush();

      const body = parseBody(fetchSpy.mock.calls[0][1]?.body);
      expect(body.events[0].tags.scrubbed).toBe('true');
    });

    it('drops event if beforeSend returns null', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: 1 }), { status: 202 })
      );

      init({
        dsn: DSN,
        beforeSend: (_event) => null, // Drop all
      });

      captureException(new Error('Ignore me'));
      await flush();

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('does not crash if beforeSend throws', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: 1 }), { status: 202 })
      );

      init({
        dsn: DSN,
        beforeSend: () => {
          throw new Error('User bug in beforeSend');
        },
      });

      // Must not throw
      expect(() => {
        captureException(new Error('Resilient error'));
      }).not.toThrow();

      await flush();

      // Original event sent safely
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const body = parseBody(fetchSpy.mock.calls[0][1]?.body);
      expect(body.events[0].exception.value).toBe('Resilient error');
    });
  });

  describe('T6.6: Status Codes & Error Handling', () => {
    it('stops sending for the session on 401 Unauthorized', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ error: 'UNAUTHORIZED' }), { status: 401 })
      );

      init({ dsn: DSN, debug: true });
      captureException(new Error('First event'));
      await flush();

      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Second event should be silently dropped, no network request
      captureException(new Error('Second event'));
      await flush();

      expect(fetchSpy).toHaveBeenCalledTimes(1); // Still 1!
    });

    it('does not retry on 413 Payload Too Large', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ error: 'PAYLOAD_TOO_LARGE' }), { status: 413 })
      );

      init({ dsn: DSN });
      captureException(new Error('Huge event'));
      await flush();

      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Flushing again should not re-attempt the 413 event
      await flush();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('respects Retry-After on 429 Rate Limited', async () => {
      const headers = new Headers();
      headers.set('Retry-After', '60');
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ error: 'RATE_LIMITED' }), {
          status: 429,
          headers,
        })
      );

      init({ dsn: DSN });
      captureException(new Error('Rate limited event'));
      await flush();

      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Attempt immediate subsequent send — should be paused
      captureException(new Error('Another event'));
      await flush();

      expect(fetchSpy).toHaveBeenCalledTimes(1); // Still 1 because paused!
    });

    it('handles dead DSN / network failure by buffering to offline storage', async () => {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));

      init({ dsn: DSN });
      captureException(new Error('Network dead error'));
      await flush();

      // Check localStorage offline buffer
      const offline = loadAndClearOfflineEvents();
      expect(offline.events).toHaveLength(1);
      expect(offline.events[0].exception?.value).toBe('Network dead error');
    });
  });

  describe('T6.4: Offline Buffer & Cap', () => {
    it('caps stored offline events at 50 and records dropped count', () => {
      const makeEvent = (i: number): BrowserEvent => ({
        eventId: `evt-${i}`,
        timestamp: new Date().toISOString(),
        level: 'error',
        message: `Error number ${i}`,
      });

      // Save 60 events
      const events: BrowserEvent[] = [];
      for (let i = 0; i < 60; i++) {
        events.push(makeEvent(i));
      }

      saveOfflineEvents(events);

      const result = loadAndClearOfflineEvents();
      expect(result.events).toHaveLength(50);
      expect(result.droppedCount).toBe(10);
      // Oldest dropped, latest kept: evt-10 to evt-59
      expect(result.events[0].eventId).toBe('evt-10');
      expect(result.events[49].eventId).toBe('evt-59');
    });

    it('flushes previously offline buffered events on next init', async () => {
      const makeEvent = (i: number): BrowserEvent => ({
        eventId: `offline-evt-${i}`,
        timestamp: new Date().toISOString(),
        level: 'error',
        message: `Offline buffered error ${i}`,
      });

      saveOfflineEvents([makeEvent(1), makeEvent(2)]);

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: 2 }), { status: 202 })
      );

      // New init should load and send the 2 buffered events
      init({ dsn: DSN });
      await flush();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const body = parseBody(fetchSpy.mock.calls[0][1]?.body);
      expect(body.events).toHaveLength(2);
      expect(body.events[0].eventId).toBe('offline-evt-1');
      expect(body.events[1].eventId).toBe('offline-evt-2');
    });
  });
});
