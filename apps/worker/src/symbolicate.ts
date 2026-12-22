// ─── Symbolication Engine (Phase 8 / T8.2 - T8.5) ───
// Resolves minified frames to original source positions using SourceMapConsumer.
// LRU consumer cache (max 20), source context extraction (5 lines either side),
// error safety, and database persistence.

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { SourceMapConsumer, type NullableMappedPosition } from 'source-map';
import type { Pool } from 'pg';
import { isVendorFrame, type StackFrame } from '@fingerprint/core';

export interface SourceContextLine {
  lineno: number;
  line: string;
  isCurrent: boolean;
}

export interface ResolvedFrame extends StackFrame {
  context?: SourceContextLine[];
}

export interface SymbolicateJobData {
  eventId: string;
  issueId: string;
  release?: string | null;
}

interface CacheEntry {
  consumer: SourceMapConsumer;
  sha256: string;
  lastUsed: number;
}

// T8.3: LRU Cache of parsed consumers (max 20)
export class SourceMapCache {
  private readonly maxSize: number;
  private cache = new Map<string, CacheEntry>();

  constructor(maxSize = 20) {
    this.maxSize = maxSize;
  }

  async getOrLoad(
    sha256: string,
    storagePath: string,
    content?: string | null
  ): Promise<SourceMapConsumer> {
    const existing = this.cache.get(sha256);
    if (existing) {
      existing.lastUsed = Date.now();
      return existing.consumer;
    }

    // Read and parse source map
    const rawContent = content ?? (await fs.readFile(storagePath, 'utf-8'));
    const rawMap = JSON.parse(rawContent);
    const consumer = await new SourceMapConsumer(rawMap);

    // Evict oldest if full
    if (this.cache.size >= this.maxSize) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;

      for (const [key, entry] of this.cache.entries()) {
        if (entry.lastUsed < oldestTime) {
          oldestTime = entry.lastUsed;
          oldestKey = key;
        }
      }

      if (oldestKey) {
        const evicted = this.cache.get(oldestKey);
        this.cache.delete(oldestKey);
        if (evicted) {
          evicted.consumer.destroy();
        }
      }
    }

    this.cache.set(sha256, {
      consumer,
      sha256,
      lastUsed: Date.now(),
    });

    return consumer;
  }

  size(): number {
    return this.cache.size;
  }

  clear(): void {
    for (const entry of this.cache.values()) {
      entry.consumer.destroy();
    }
    this.cache.clear();
  }
}

export const globalSourceMapCache = new SourceMapCache(20);

export function extractSourceContext(
  consumer: SourceMapConsumer,
  sourcePath: string,
  targetLine: number
): SourceContextLine[] | undefined {
  try {
    const content = consumer.sourceContentFor(sourcePath, true);
    if (!content) return undefined;

    const lines = content.split(/\r?\n/);
    const totalLines = lines.length;

    const startLine = Math.max(1, targetLine - 5);
    const endLine = Math.min(totalLines, targetLine + 5);

    const context: SourceContextLine[] = [];
    for (let l = startLine; l <= endLine; l++) {
      const lineStr = lines[l - 1] ?? '';
      context.push({
        lineno: l,
        line: lineStr.slice(0, 500), // bounded line length
        isCurrent: l === targetLine,
      });
    }

    return context;
  } catch {
    return undefined;
  }
}

export async function symbolicateEvent(
  jobData: SymbolicateJobData,
  pool: Pool,
  cache = globalSourceMapCache
): Promise<{ status: 'ok' | 'no_map' | 'failed' | 'not_needed'; error?: string }> {
  // 1. Fetch event
  const { rows: eventRows } = await pool.query<{
    id: string;
    project_id: string;
    release: string | null;
    raw_frames: StackFrame[];
    received_at: string;
  }>(
    `SELECT id, project_id, release, raw_frames, received_at
     FROM events
     WHERE id = $1
     LIMIT 1`,
    [jobData.eventId]
  );

  const event = eventRows[0];
  if (!event) {
    return { status: 'failed', error: 'Event not found' };
  }

  const rawFrames = Array.isArray(event.raw_frames) ? event.raw_frames : [];
  if (!event.release || rawFrames.length === 0) {
    await pool.query(
      `UPDATE events
       SET symbolication_status = 'not_needed'
       WHERE id = $1`,
      [event.id]
    );
    return { status: 'not_needed' };
  }

  // 2. Lookup release artifacts for this release
  const { rows: artifactRows } = await pool.query<{
    id: string;
    name: string;
    kind: string;
    sha256: string;
    storage_path: string;
    content: string | null;
  }>(
    `SELECT ra.id, ra.name, ra.kind, ra.sha256, ra.storage_path, ra.content
     FROM release_artifacts ra
     JOIN releases r ON r.id = ra.release_id
     WHERE r.project_id = $1 AND r.version = $2 AND ra.kind = 'sourcemap'`,
    [event.project_id, event.release]
  );

  if (artifactRows.length === 0) {
    await pool.query(
      `UPDATE events
       SET symbolication_status = 'no_map',
           symbolication_error = 'No sourcemap uploaded for release'
       WHERE id = $1`,
      [event.id]
    );
    return { status: 'no_map' };
  }

  try {
    const resolvedFrames: ResolvedFrame[] = [];
    let anyResolved = false;

    // Build artifact lookup map by name and basename
    const artifactMap = new Map<string, typeof artifactRows[0]>();
    for (const art of artifactRows) {
      artifactMap.set(art.name, art);
      const base = path.basename(art.name);
      artifactMap.set(base, art);
      if (base.endsWith('.map')) {
        artifactMap.set(base.slice(0, -4), art);
      }
    }

    // Default fallback artifact if only one map exists
    const defaultArtifact = artifactRows.length === 1 ? artifactRows[0] : null;

    for (const frame of rawFrames) {
      if (!frame.lineno || frame.colno == null) {
        resolvedFrames.push(frame);
        continue;
      }

      // Find matching artifact
      const frameFile = frame.filename ? (path.basename(frame.filename).split('?')[0] ?? '') : '';
      const matchingArtifact = artifactMap.get(frameFile) || artifactMap.get(`${frameFile}.map`) || defaultArtifact;

      if (!matchingArtifact) {
        resolvedFrames.push(frame);
        continue;
      }

      // Load consumer from LRU cache
      const consumer = await cache.getOrLoad(
        matchingArtifact.sha256,
        matchingArtifact.storage_path,
        matchingArtifact.content
      );

      // Resolve original position. source-map columns are 0-based; stack-trace columns are
      // 1-based, so convert on the way in and back on the way out.
      const pos: NullableMappedPosition = consumer.originalPositionFor({
        line: frame.lineno,
        column: Math.max(0, frame.colno - 1),
      });

      if (pos && pos.source && pos.line != null) {
        anyResolved = true;
        const resolvedFilename = pos.source;
        const resolvedLineno = pos.line;
        const resolvedColno = (pos.column ?? 0) + 1;
        const resolvedFunction = pos.name || frame.function;
        const inApp = !isVendorFrame(resolvedFilename);

        // T8.5: Extract 5 lines of context either side
        const context = extractSourceContext(consumer, pos.source, pos.line);

        resolvedFrames.push({
          filename: resolvedFilename,
          function: resolvedFunction,
          lineno: resolvedLineno,
          colno: resolvedColno,
          inApp,
          context,
        });
      } else {
        resolvedFrames.push(frame);
      }
    }

    const finalStatus = anyResolved ? 'ok' : 'no_map';

    await pool.query(
      `UPDATE events
       SET frames = $1::jsonb,
           symbolication_status = $2,
           symbolication_error = NULL
       WHERE id = $3`,
      [JSON.stringify(resolvedFrames), finalStatus, event.id]
    );

    return { status: finalStatus };
  } catch (err: any) {
    // T8.4: Failure is never fatal: mark 'failed' + reason, keep raw_frames
    console.warn(`[Symbolicate] Error symbolicating event ${event.id}:`, err.message);

    await pool.query(
      `UPDATE events
       SET symbolication_status = 'failed',
           symbolication_error = $1
       WHERE id = $2`,
      [String(err.message || err), event.id]
    );

    return { status: 'failed', error: err.message };
  }
}
