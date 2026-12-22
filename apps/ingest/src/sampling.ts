// ─── Sampling & Backpressure Decision Engine ───
// Reads queue depth refreshed by a 2s background timer (NEVER getWaitingCount per request).
// Implements TechSpec §11 multi-tiered load shedding.

import type { Queue } from 'bullmq';
import type { IngestEvent } from './schema.js';

export interface SamplingDecision {
  keep: IngestEvent[];
  dropped: IngestEvent[];
  sampled: boolean;
}

const KNOWN_WINDOW_MS = 60_000;

export class SamplingEngine {
  private currentDepth: number = 0;
  private timer: NodeJS.Timeout | null = null;
  // issue hint -> last seen (ms). Only events of issues seen in the last 60s are sampled.
  private seen = new Map<string, number>();

  constructor(
    private queue: Queue | null,
    private tier1Depth: number = 5000,
    private tier2Depth: number = 20000,
    private tier3Depth: number = 50000
  ) {}

  start(intervalMs: number = 2000): void {
    if (!this.queue) return;
    this.refreshDepth();
    this.timer = setInterval(() => {
      this.refreshDepth();
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  setDepthForTesting(depth: number): void {
    this.currentDepth = depth;
  }

  getDepth(): number {
    return this.currentDepth;
  }

  private async refreshDepth(): Promise<void> {
    if (!this.queue) return;
    try {
      this.currentDepth = await this.queue.getWaitingCount();
    } catch (err) {
      console.error('Failed to refresh queue waiting count:', err);
    }
  }

  // TechSpec §11: "New and fatal errors are never sampled" — only repeats of an issue seen in
  // the last 60s may be dropped. (Previously any non-fatal event could be, including the first
  // occurrence of a brand-new error, and survival mode kept only fatal ones.)
  private isKnownIssue(projectId: string, ev: IngestEvent, now: number): boolean {
    // ponytail: cheap per-process hint (type + innermost frame, or message with digits folded)
    // instead of the spec's shared Redis set, so each ingest node keeps its own first sighting.
    // Upgrade to a Redis SET with TTL if several nodes must agree.
    const frames = ev.exception?.frames;
    const top = frames?.[frames.length - 1];
    const hint = ev.exception
      ? `${projectId}|${ev.exception.type}|${top?.filename ?? ''}|${top?.function ?? ''}`
      : `${projectId}|${(ev.message ?? '').replace(/\d+/g, '0')}`;
    const last = this.seen.get(hint);
    this.seen.set(hint, now);
    return last !== undefined && now - last < KNOWN_WINDOW_MS;
  }

  decide(projectId: string, events: IngestEvent[]): SamplingDecision {
    const depth = this.currentDepth;

    // Normal operation: under tier 1 threshold
    if (depth < this.tier1Depth) {
      return { keep: events, dropped: [], sampled: false };
    }

    const now = Date.now();
    if (this.seen.size > 10_000) {
      for (const [hint, t] of this.seen) if (now - t >= KNOWN_WINDOW_MS) this.seen.delete(hint);
    }

    // Tier 1 (5k–20k): drop 50% of known issues' events; tier 2 (20k–50k): 90%;
    // survival mode (>= 50k): all of them.
    const dropRate = depth >= this.tier3Depth ? 1 : depth >= this.tier2Depth ? 0.9 : 0.5;

    const keep: IngestEvent[] = [];
    const dropped: IngestEvent[] = [];
    for (const ev of events) {
      if (ev.level === 'fatal' || !this.isKnownIssue(projectId, ev, now) || Math.random() >= dropRate) {
        keep.push(ev);
      } else {
        dropped.push(ev);
      }
    }

    return { keep, dropped, sampled: true };
  }
}
