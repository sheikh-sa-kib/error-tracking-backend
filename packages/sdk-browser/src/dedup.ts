// ─── Source-Side Error De-duplication (T6.5) ───
// Identical (type, message, topFrame) within 5s window → one event with repeat_count.

import type { BrowserEvent } from './types.js';

export interface DedupEntry {
  key: string;
  timestamp: number;
  count: number;
  pendingEvent: BrowserEvent | null;
}

export class SourceDedup {
  private windowMs: number;
  private entries = new Map<string, DedupEntry>();

  constructor(windowMs = 5000) {
    this.windowMs = windowMs;
  }

  getDedupKey(event: BrowserEvent): string {
    const type = event.exception?.type || '';
    const message = event.exception?.value || event.message || '';
    const topFrame = event.exception?.frames?.[0];
    const frameStr = topFrame
      ? `${topFrame.filename || ''}:${topFrame.lineno || 0}:${topFrame.colno || 0}:${topFrame.function || ''}`
      : '';
    return `${type}::${message}::${frameStr}`;
  }

  /**
   * Checks if an event is a duplicate within the 5s window.
   * If duplicate, mutates existing pending event's repeat_count and returns deduplicated: true.
   * If new, tracks it and returns deduplicated: false.
   */
  check(event: BrowserEvent): { deduplicated: boolean; repeatCount: number } {
    const now = Date.now();
    const key = this.getDedupKey(event);
    const existing = this.entries.get(key);

    if (existing && now - existing.timestamp <= this.windowMs) {
      existing.count += 1;
      existing.timestamp = now;
      if (existing.pendingEvent) {
        existing.pendingEvent.repeat_count = existing.count;
      }
      return { deduplicated: true, repeatCount: existing.count };
    }

    const entry: DedupEntry = {
      key,
      timestamp: now,
      count: 1,
      pendingEvent: event,
    };
    event.repeat_count = 1;
    this.entries.set(key, entry);
    this.cleanup(now);

    return { deduplicated: false, repeatCount: 1 };
  }

  /**
   * Called when an event leaves the transport queue/is dispatched.
   */
  onDispatched(event: BrowserEvent): void {
    const key = this.getDedupKey(event);
    const existing = this.entries.get(key);
    if (existing && existing.pendingEvent === event) {
      existing.pendingEvent = null;
    }
  }

  private cleanup(now: number): void {
    if (this.entries.size > 200) {
      for (const [k, v] of this.entries.entries()) {
        if (now - v.timestamp > this.windowMs) {
          this.entries.delete(k);
        }
      }
    }
  }

  clear(): void {
    this.entries.clear();
  }
}
