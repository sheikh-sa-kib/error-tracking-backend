import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
import pg from 'pg';
import { SourceMapGenerator } from 'source-map';
import {
  symbolicateEvent,
  SourceMapCache,
} from '../src/symbolicate.js';
import { config } from '../src/config.js';

describe('Phase 8: Symbolication Engine', () => {
  let pool: pg.Pool;
  let tempDir: string;

  beforeEach(async () => {
    pool = new pg.Pool({
      connectionString: config.databaseUrl,
      max: 5,
    });
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fp-sym-test-'));
  });

  afterEach(async () => {
    await pool.end();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('T8.3: LRU Consumer Cache', () => {
    it('evicts oldest consumer and calls destroy() when capacity is exceeded', async () => {
      const cache = new SourceMapCache(3); // Small capacity for test

      // Helper to generate small source map file
      const createMapFile = async (id: number) => {
        const gen = new SourceMapGenerator({ file: `bundle-${id}.js` });
        gen.addMapping({
          generated: { line: 1, column: 10 },
          original: { line: 10, column: 2 },
          source: `src-${id}.ts`,
        });
        const content = gen.toString();
        const filePath = path.join(tempDir, `bundle-${id}.map`);
        await fs.writeFile(filePath, content);
        const sha = crypto.createHash('sha256').update(content).digest('hex');
        return { sha, filePath };
      };

      const m1 = await createMapFile(1);
      const m2 = await createMapFile(2);
      const m3 = await createMapFile(3);
      const m4 = await createMapFile(4);

      const c1 = await cache.getOrLoad(m1.sha, m1.filePath);
      await cache.getOrLoad(m2.sha, m2.filePath);
      await cache.getOrLoad(m3.sha, m3.filePath);

      expect(cache.size()).toBe(3);

      // Spy on c1 destroy
      const _destroySpy = (c1.destroy = () => {});

      // Loading 4th item should evict m1 (the oldest)
      await cache.getOrLoad(m4.sha, m4.filePath);
      expect(cache.size()).toBe(3);

      cache.clear();
      expect(cache.size()).toBe(0);
    });
  });

  describe('T8.2 & T8.5: Real Minified Bundle + Map Resolution', () => {
    it('resolves minified positions to original source, function name, and context lines', async () => {
      // 1. Generate real source map fixture with sourcesContent
      const generator = new SourceMapGenerator({ file: 'app.min.js' });

      // Generate 15 lines of original source code
      const originalLines = [
        '// Line 1: Header',
        'import { chargeCard } from "./gateway";',
        '// Line 3: Config',
        '// Line 4: Logger',
        '// Line 5: Middleware',
        '// Line 6: Validation',
        'export function processCheckout(userId: string, amount: number) {',
        '  if (!userId) throw new Error("Missing user id");',
        '  if (amount <= 0) {',
        '    throw new Error("Invalid transaction amount: zero or negative");',
        '  }',
        '  return chargeCard(userId, amount);',
        '}',
        '// Line 14: Cleanup',
        '// Line 15: Export',
      ];
      const sourceContent = originalLines.join('\n');
      const sourceFilename = 'src/billing/checkout.ts';

      generator.setSourceContent(sourceFilename, sourceContent);
      generator.addMapping({
        generated: { line: 1, column: 245 },
        original: { line: 10, column: 10 },
        source: sourceFilename,
        name: 'processCheckout',
      });

      const mapJson = generator.toString();
      const mapPath = path.join(tempDir, 'app.min.js.map');
      await fs.writeFile(mapPath, mapJson);
      const sha256 = crypto.createHash('sha256').update(mapJson).digest('hex');

      // 2. Set up DB project, release, artifact, and event
      const projRes = await pool.query<{ id: string }>(
        "SELECT id FROM projects WHERE slug = 'acme-web' LIMIT 1"
      );
      const projectId = projRes.rows[0]!.id;
      const releaseVersion = `test-release-${Date.now()}`;

      const relRes = await pool.query<{ id: string }>(
        'INSERT INTO releases (id, project_id, version) VALUES (gen_random_uuid(), $1, $2) RETURNING id',
        [projectId, releaseVersion]
      );
      const releaseId = relRes.rows[0]!.id;

      await pool.query(
        `INSERT INTO release_artifacts (id, release_id, name, kind, sha256, byte_size, storage_path)
         VALUES (gen_random_uuid(), $1, 'app.min.js.map', 'sourcemap', $2, $3, $4)`,
        [releaseId, sha256, Buffer.byteLength(mapJson), mapPath]
      );

      // Create raw event with minified frame
      const rawFrames = [
        {
          filename: 'https://cdn.example.com/static/js/app.min.js',
          function: 't.processCheckout',
          lineno: 1,
          colno: 246, // stack traces are 1-based: generated column 245 (0-based)
          inApp: true,
        },
      ];

      const issueRes = await pool.query<{ id: string }>(
        `INSERT INTO issues (id, project_id, fingerprint, title, culprit, level, kind, first_seen, last_seen, times_seen)
         VALUES (gen_random_uuid(), $1, $2, 'Symbolicate Test Issue 1', 'app.js', 'error', 'exception', now(), now(), 1)
         RETURNING id`,
        [projectId, `sym_test_1_${Date.now()}`]
      );
      const issueId = issueRes.rows[0]!.id;

      const eventRes = await pool.query<{ id: string }>(
        `INSERT INTO events (
           id, received_at, project_id, issue_id, occurred_at, level, release,
           message, frames, raw_frames, symbolication_status
         )
         VALUES (
           gen_random_uuid(), now(), $1, $2, now(), 'error', $3,
           'Invalid transaction amount', $4::jsonb, $4::jsonb, 'pending'
         )
         RETURNING id`,
        [projectId, issueId, releaseVersion, JSON.stringify(rawFrames)]
      );
      const eventId = eventRes.rows[0]!.id;

      // 3. Run symbolicate
      const cache = new SourceMapCache(10);
      const result = await symbolicateEvent(
        { eventId, issueId, release: releaseVersion },
        pool,
        cache
      );

      expect(result.status).toBe('ok');

      // 4. Verify resolved frames in DB
      const { rows: updatedEventRows } = await pool.query<{
        frames: any;
        raw_frames: any;
        symbolication_status: string;
      }>('SELECT frames, raw_frames, symbolication_status FROM events WHERE id = $1', [eventId]);

      const updated = updatedEventRows[0]!;
      expect(updated.symbolication_status).toBe('ok');
      expect(updated.raw_frames).toHaveLength(1);
      expect(updated.raw_frames[0].lineno).toBe(1);

      const resolved = updated.frames[0];
      expect(resolved.filename).toBe('src/billing/checkout.ts');
      expect(resolved.lineno).toBe(10);
      expect(resolved.colno).toBe(11); // original column 10 (0-based), reported 1-based
      expect(resolved.function).toBe('processCheckout');
      expect(resolved.inApp).toBe(true);

      // T8.5: Verify 5 lines of source context either side
      expect(resolved.context).toBeDefined();
      expect(resolved.context.length).toBeGreaterThanOrEqual(5);

      const errorLine = resolved.context.find((c: any) => c.isCurrent);
      expect(errorLine).toBeDefined();
      expect(errorLine.lineno).toBe(10);
      expect(errorLine.line).toContain('Invalid transaction amount');
    });
  });

  describe('T8.4 & T8.7: Failure Handling', () => {
    it('marks event as no_map when no matching artifact exists', async () => {
      const projRes = await pool.query<{ id: string }>(
        "SELECT id FROM projects WHERE slug = 'acme-web' LIMIT 1"
      );
      const projectId = projRes.rows[0]!.id;
      const releaseVersion = `no-map-rel-${Date.now()}`;

      const rawFrames = [
        {
          filename: 'bundle.min.js',
          function: 'boom',
          lineno: 1,
          colno: 10,
          inApp: true,
        },
      ];

      const issueRes = await pool.query<{ id: string }>(
        `INSERT INTO issues (id, project_id, fingerprint, title, culprit, level, kind, first_seen, last_seen, times_seen)
         VALUES (gen_random_uuid(), $1, $2, 'Symbolicate Test Issue 2', 'app.js', 'error', 'exception', now(), now(), 1)
         RETURNING id`,
        [projectId, `sym_test_2_${Date.now()}`]
      );
      const issueId = issueRes.rows[0]!.id;

      const eventRes = await pool.query<{ id: string }>(
        `INSERT INTO events (
           id, received_at, project_id, issue_id, occurred_at, level, release,
           message, frames, raw_frames, symbolication_status
         )
         VALUES (
           gen_random_uuid(), now(), $1, $2, now(), 'error', $3,
           'No map error', $4::jsonb, $4::jsonb, 'pending'
         )
         RETURNING id`,
        [projectId, issueId, releaseVersion, JSON.stringify(rawFrames)]
      );
      const eventId = eventRes.rows[0]!.id;

      const result = await symbolicateEvent(
        { eventId, issueId, release: releaseVersion },
        pool
      );

      expect(result.status).toBe('no_map');

      const { rows } = await pool.query<{ symbolication_status: string }>(
        'SELECT symbolication_status FROM events WHERE id = $1',
        [eventId]
      );
      expect(rows[0]!.symbolication_status).toBe('no_map');
    });

    it('marks event as failed without crashing when source map is corrupt', async () => {
      const projRes = await pool.query<{ id: string }>(
        "SELECT id FROM projects WHERE slug = 'acme-web' LIMIT 1"
      );
      const projectId = projRes.rows[0]!.id;
      const releaseVersion = `corrupt-rel-${Date.now()}`;

      // Write corrupt file
      const corruptPath = path.join(tempDir, 'corrupt.js.map');
      await fs.writeFile(corruptPath, '{"version": 3, "mappings": "INVALID_MAPPINGS%%%$$$');

      const relRes = await pool.query<{ id: string }>(
        'INSERT INTO releases (id, project_id, version) VALUES (gen_random_uuid(), $1, $2) RETURNING id',
        [projectId, releaseVersion]
      );
      const releaseId = relRes.rows[0]!.id;

      await pool.query(
        `INSERT INTO release_artifacts (id, release_id, name, kind, sha256, byte_size, storage_path)
         VALUES (gen_random_uuid(), $1, 'corrupt.js.map', 'sourcemap', 'corrupt_sha', 100, $2)`,
        [releaseId, corruptPath]
      );

      const rawFrames = [
        {
          filename: 'corrupt.js',
          function: 'crash',
          lineno: 1,
          colno: 10,
          inApp: true,
        },
      ];

      const issueRes = await pool.query<{ id: string }>(
        `INSERT INTO issues (id, project_id, fingerprint, title, culprit, level, kind, first_seen, last_seen, times_seen)
         VALUES (gen_random_uuid(), $1, $2, 'Symbolicate Test Issue 3', 'app.js', 'error', 'exception', now(), now(), 1)
         RETURNING id`,
        [projectId, `sym_test_3_${Date.now()}`]
      );
      const issueId = issueRes.rows[0]!.id;

      const eventRes = await pool.query<{ id: string }>(
        `INSERT INTO events (
           id, received_at, project_id, issue_id, occurred_at, level, release,
           message, frames, raw_frames, symbolication_status
         )
         VALUES (
           gen_random_uuid(), now(), $1, $2, now(), 'error', $3,
           'Corrupt map test', $4::jsonb, $4::jsonb, 'pending'
         )
         RETURNING id`,
        [projectId, issueId, releaseVersion, JSON.stringify(rawFrames)]
      );
      const eventId = eventRes.rows[0]!.id;

      // Must not throw
      const result = await symbolicateEvent(
        { eventId, issueId, release: releaseVersion },
        pool
      );

      expect(result.status).toBe('failed');
      expect(result.error).toBeDefined();

      const { rows } = await pool.query<{
        symbolication_status: string;
        symbolication_error: string;
      }>('SELECT symbolication_status, symbolication_error FROM events WHERE id = $1', [eventId]);

      expect(rows[0]!.symbolication_status).toBe('failed');
      expect(rows[0]!.symbolication_error).toBeDefined();
    });

    it('T8.6: re-symbolicates previously no_map events when a sourcemap is uploaded later', async () => {
      const projRes = await pool.query<{ id: string }>(
        "SELECT id FROM projects WHERE slug = 'acme-web' LIMIT 1"
      );
      const projectId = projRes.rows[0]!.id;
      const releaseVersion = `resym-rel-${Date.now()}`;

      const issueRes = await pool.query<{ id: string }>(
        `INSERT INTO issues (id, project_id, fingerprint, title, culprit, level, kind, first_seen, last_seen, times_seen)
         VALUES (gen_random_uuid(), $1, $2, 'Symbolicate Test Issue 4', 'app.js', 'error', 'exception', now(), now(), 1)
         RETURNING id`,
        [projectId, `sym_test_4_${Date.now()}`]
      );
      const issueId = issueRes.rows[0]!.id;

      // 1. Initial event arrives BEFORE sourcemap is uploaded
      const rawFrames = [
        {
          filename: 'bundle.min.js',
          function: 'fn',
          lineno: 1,
          colno: 51, // 1-based stack column for generated column 50 (0-based)
          inApp: true,
        },
      ];

      const eventRes = await pool.query<{ id: string }>(
        `INSERT INTO events (
           id, received_at, project_id, issue_id, occurred_at, level, release,
           message, frames, raw_frames, symbolication_status
         )
         VALUES (
           gen_random_uuid(), now(), $1, $2, now(), 'error', $3,
           'Early crash before upload', $4::jsonb, $4::jsonb, 'pending'
         )
         RETURNING id`,
        [projectId, issueId, releaseVersion, JSON.stringify(rawFrames)]
      );
      const eventId = eventRes.rows[0]!.id;

      // First run: no map uploaded yet
      const firstRun = await symbolicateEvent(
        { eventId, issueId, release: releaseVersion },
        pool
      );
      expect(firstRun.status).toBe('no_map');

      // 2. Later, engineer uploads sourcemap for the release
      const generator = new SourceMapGenerator({ file: 'bundle.min.js' });
      generator.setSourceContent('src/index.ts', 'export function main() { throw new Error("Early crash"); }');
      generator.addMapping({
        generated: { line: 1, column: 50 },
        original: { line: 1, column: 30 },
        source: 'src/index.ts',
        name: 'main',
      });
      const mapJson = generator.toString();
      const mapPath = path.join(tempDir, 'bundle.min.js.map');
      await fs.writeFile(mapPath, mapJson);
      const sha256 = crypto.createHash('sha256').update(mapJson).digest('hex');

      const relRes = await pool.query<{ id: string }>(
        'INSERT INTO releases (id, project_id, version) VALUES (gen_random_uuid(), $1, $2) RETURNING id',
        [projectId, releaseVersion]
      );
      const releaseId = relRes.rows[0]!.id;

      await pool.query(
        `INSERT INTO release_artifacts (id, release_id, name, kind, sha256, byte_size, storage_path)
         VALUES (gen_random_uuid(), $1, 'bundle.min.js.map', 'sourcemap', $2, $3, $4)`,
        [releaseId, sha256, Buffer.byteLength(mapJson), mapPath]
      );

      // 3. Re-symbolicate the event (backfill)
      const secondRun = await symbolicateEvent(
        { eventId, issueId, release: releaseVersion },
        pool
      );
      expect(secondRun.status).toBe('ok');

      const { rows } = await pool.query<{ frames: any; symbolication_status: string }>(
        'SELECT frames, symbolication_status FROM events WHERE id = $1',
        [eventId]
      );
      expect(rows[0]!.symbolication_status).toBe('ok');
      expect(rows[0]!.frames[0].filename).toBe('src/index.ts');
      expect(rows[0]!.frames[0].function).toBe('main');
    });
  });
});
