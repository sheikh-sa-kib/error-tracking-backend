// ─── Release Artifact Upload Endpoint (T8.1, T8.6) ───
// POST /api/releases/:release/artifacts
// Multipart upload, ≤20MB, .map and .js only, sha256 hash, path traversal guard,
// and automatic re-symbolication backfill for unresolved events.

import { NextRequest, NextResponse } from 'next/server';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { pool } from '@/lib/db';
import { getCurrentUser } from '@/lib/auth';

const MAX_FILE_SIZE = 20 * 1024 * 1024; // 20 MB

let symbolicateQueue: Queue | null = null;

function getSymbolicateQueue(): Queue {
  if (!symbolicateQueue) {
    const redisUrl = process.env['REDIS_URL'] || 'redis://localhost:6381';
    const redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
    symbolicateQueue = new Queue('symbolicate', { connection: redis });
  }
  return symbolicateQueue;
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ release: string }> }
) {
  try {
    const { release } = await params;
    const releaseVersion = decodeURIComponent(release);

    if (!releaseVersion || releaseVersion.trim().length === 0) {
      return NextResponse.json({ error: 'Release version is required' }, { status: 400 });
    }

    // 1. Authenticate via Project Key or Session Cookie
    let projectId: string | null = null;

    const authHeader = req.headers.get('Authorization') || req.headers.get('X-Fingerprint-Key');
    if (authHeader) {
      const key = authHeader.replace(/^Bearer\s+/i, '').trim();
      const { rows } = await pool.query<{ project_id: string }>(
        `SELECT project_id FROM project_keys
         WHERE key = $1 AND (retired_at IS NULL OR retired_at > NOW())
         LIMIT 1`,
        [key]
      );
      if (rows.length > 0 && rows[0]?.project_id) {
        projectId = rows[0].project_id;
      }
    }

    if (!projectId) {
      const user = await getCurrentUser();
      if (!user) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
      // Use user's primary project (e.g. acme-web or query param)
      const projectSlug = req.nextUrl.searchParams.get('project') || 'acme-web';
      const { rows } = await pool.query<{ id: string }>(
        'SELECT id FROM projects WHERE slug = $1 LIMIT 1',
        [projectSlug]
      );
      if (rows.length > 0 && rows[0]?.id) {
        projectId = rows[0].id;
      }
    }

    if (!projectId) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 });
    }

    // 2. Parse Multipart FormData
    const formData = await req.formData();
    const file = formData.get('file');

    if (!file || typeof file === 'string' || !(file instanceof Blob)) {
      return NextResponse.json(
        { error: 'Missing file in multipart form field "file"' },
        { status: 400 }
      );
    }

    // Size check
    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json(
        { error: `File exceeds maximum allowed size of 20MB (${file.size} bytes)` },
        { status: 413 }
      );
    }

    // Filename & Path Traversal Guard (T8.1)
    const customName = formData.get('name');
    const rawName = (typeof customName === 'string' && customName) ? customName : file.name;
    const sanitizedName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '');

    if (!sanitizedName.endsWith('.map') && !sanitizedName.endsWith('.js')) {
      return NextResponse.json(
        { error: 'Only .map and .js files are allowed as release artifacts' },
        { status: 400 }
      );
    }

    const kind = sanitizedName.endsWith('.map') ? 'sourcemap' : 'source';

    // Read buffer and compute sha256
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

    // 3. Write to disk
    // Storage path: ./data/artifacts/<projectId>/<releaseVersion>/<sanitizedName>
    const projectDirSlug = projectId.replace(/[^a-zA-Z0-9_-]/g, '');
    const safeRelease = releaseVersion.replace(/[^a-zA-Z0-9._@-]/g, '_');
    const storageDir = path.resolve(process.cwd(), 'data/artifacts', projectDirSlug, safeRelease);
    await fs.mkdir(storageDir, { recursive: true });

    const storagePath = path.join(storageDir, sanitizedName);
    await fs.writeFile(storagePath, buffer);

    // 4. Upsert in Postgres
    // 4a. Ensure release row exists
    const releaseUpsert = await pool.query<{ id: string }>(
      `INSERT INTO releases (id, project_id, version)
       VALUES (gen_random_uuid(), $1, $2)
       ON CONFLICT (project_id, version) DO UPDATE SET version = EXCLUDED.version
       RETURNING id`,
      [projectId, releaseVersion]
    );
    const releaseId = releaseUpsert.rows[0]?.id;
    if (!releaseId) {
      throw new Error('Failed to create or find release');
    }

    // 4b. Upsert release_artifacts row
    const artifactUpsert = await pool.query<{ id: string }>(
      `INSERT INTO release_artifacts (
         id, release_id, name, kind, sha256, byte_size, storage_path
       )
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)
       ON CONFLICT (release_id, name) DO UPDATE
         SET sha256 = EXCLUDED.sha256,
             byte_size = EXCLUDED.byte_size,
             storage_path = EXCLUDED.storage_path
       RETURNING id`,
      [releaseId, sanitizedName, kind, sha256, buffer.byteLength, storagePath]
    );
    const artifactId = artifactUpsert.rows[0]?.id;

    // 5. T8.6 Re-symbolication Backfill
    // Find up to 1,000 unresolved events for this release
    let enqueuedCount = 0;
    if (kind === 'sourcemap') {
      const { rows: unresolvedEvents } = await pool.query<{ id: string; issue_id: string }>(
        `SELECT id, issue_id FROM events
         WHERE project_id = $1 AND release = $2 AND symbolication_status IN ('pending', 'no_map', 'failed')
         ORDER BY received_at DESC
         LIMIT 1000`,
        [projectId, releaseVersion]
      );

      if (unresolvedEvents.length > 0) {
        const queue = getSymbolicateQueue();
        for (const evt of unresolvedEvents) {
          await queue.add('sym', {
            eventId: evt.id,
            issueId: evt.issue_id,
            release: releaseVersion,
          });
        }
        enqueuedCount = unresolvedEvents.length;

        // Mark them as pending
        await pool.query(
          `UPDATE events
           SET symbolication_status = 'pending'
           WHERE id = ANY($1::uuid[])`,
          [unresolvedEvents.map((e) => e.id)]
        );
      }
    }

    return NextResponse.json(
      {
        artifactId,
        release: releaseVersion,
        name: sanitizedName,
        kind,
        sha256,
        byteSize: buffer.byteLength,
        reSymbolicatedCount: enqueuedCount,
      },
      { status: 201 }
    );
  } catch (err: any) {
    console.error('[ArtifactUpload] Error uploading release artifact:', err);
    return NextResponse.json(
      { error: err.message || 'Internal server error' },
      { status: 500 }
    );
  }
}
