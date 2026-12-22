// ─── Breadcrumb Ring Buffer ───
// A fixed-size circular buffer for breadcrumbs.
// Oldest entries are evicted when the buffer is full.
// Each entry is capped at 200 chars for the message.

import type { Breadcrumb } from './types.js';

const DEFAULT_MAX_BREADCRUMBS = 30;
const MAX_MESSAGE_LENGTH = 200;

export class BreadcrumbBuffer {
  private readonly buffer: (Breadcrumb | undefined)[];
  private head = 0;
  private count = 0;
  private readonly maxSize: number;

  constructor(maxSize: number = DEFAULT_MAX_BREADCRUMBS) {
    this.maxSize = maxSize;
    this.buffer = new Array(maxSize);
  }

  /**
   * Add a breadcrumb. If the buffer is full, the oldest entry is evicted.
   */
  add(breadcrumb: Breadcrumb): void {
    // Cap message length
    const capped: Breadcrumb = {
      ...breadcrumb,
      message:
        breadcrumb.message.length > MAX_MESSAGE_LENGTH
          ? breadcrumb.message.slice(0, MAX_MESSAGE_LENGTH)
          : breadcrumb.message,
    };

    this.buffer[this.head] = capped;
    this.head = (this.head + 1) % this.maxSize;
    if (this.count < this.maxSize) {
      this.count++;
    }
  }

  /**
   * Get all breadcrumbs in chronological order (oldest first).
   */
  getAll(): Breadcrumb[] {
    if (this.count === 0) return [];

    const result: Breadcrumb[] = [];

    if (this.count < this.maxSize) {
      // Buffer hasn't wrapped yet
      for (let i = 0; i < this.count; i++) {
        const item = this.buffer[i];
        if (item) result.push(item);
      }
    } else {
      // Buffer has wrapped: read from head (oldest) to head-1 (newest)
      for (let i = 0; i < this.maxSize; i++) {
        const idx = (this.head + i) % this.maxSize;
        const item = this.buffer[idx];
        if (item) result.push(item);
      }
    }

    return result;
  }

  /** Current number of breadcrumbs in the buffer */
  get size(): number {
    return this.count;
  }

  /** Clear all breadcrumbs */
  clear(): void {
    this.buffer.fill(undefined);
    this.head = 0;
    this.count = 0;
  }
}
