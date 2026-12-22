// ─── Database Seed Script ───
// Generates realistic development and demo data per Schema.md §9:
// - 3 users, 2 projects (acme-web, acme-api), memberships
// - 3 project keys (including 1 retired key with overlap)
// - 40 realistic issues across 5 levels and 4 statuses (1 regressed, 1 ignored-until)
// - ~8,000 events distributed across 3 months with realistic frames/breadcrumbs/tags
// - Real hourly rollups into issue_hourly via rollup.ts
// - Releases and source map artifacts
// - Alert rules, alert states, and notifications
// - Dead letter queue rows

import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import * as argon2 from 'argon2';
import { runHourlyRollup, recomputeUsersAffected } from './rollup.js';
import { verifyIntegrity } from './verify-integrity.js';

const DATABASE_URL =
  process.env['DATABASE_URL'] ?? 'postgres://fp:fp@localhost:5435/fingerprint';

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

interface IssueSeedSpec {
  project: 'acme-web' | 'acme-api';
  title: string;
  culprit: string;
  kind: 'exception' | 'message';
  level: 'debug' | 'info' | 'warning' | 'error' | 'fatal';
  status: 'unresolved' | 'resolved' | 'ignored' | 'regressed';
  exceptionType?: string;
  exceptionValue?: string;
  weight: number; // For event count distribution
}

const ISSUE_SPECS: IssueSeedSpec[] = [
  // acme-web (25 issues)
  {
    project: 'acme-web',
    title: "TypeError: Cannot read properties of undefined (reading 'map')",
    culprit: 'renderProductGrid(src/components/ProductGrid.tsx)',
    kind: 'exception',
    level: 'error',
    status: 'unresolved',
    exceptionType: 'TypeError',
    exceptionValue: "Cannot read properties of undefined (reading 'map')",
    weight: 1200,
  },
  {
    project: 'acme-web',
    title: 'ChunkLoadError: Loading chunk 404 failed',
    culprit: 'LazyRoute(src/router.tsx)',
    kind: 'exception',
    level: 'error',
    status: 'unresolved',
    exceptionType: 'ChunkLoadError',
    exceptionValue: 'Loading chunk 404 failed (https://app.acme.com/assets/chunk.4f2a.js)',
    weight: 750,
  },
  {
    project: 'acme-web',
    title: "SyntaxError: Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON",
    culprit: 'fetchUserData(src/api/client.ts)',
    kind: 'exception',
    level: 'error',
    status: 'unresolved',
    exceptionType: 'SyntaxError',
    exceptionValue: "Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON",
    weight: 450,
  },
  {
    project: 'acme-web',
    title: 'Failed to fetch /api/v1/cart/checkout (status 502)',
    culprit: 'submitCheckout(src/services/checkout.ts)',
    kind: 'message',
    level: 'error',
    status: 'unresolved',
    weight: 350,
  },
  {
    project: 'acme-web',
    title: "ReferenceError: process is not defined in browser context",
    culprit: 'getEnvironment(src/utils/env.ts)',
    kind: 'exception',
    level: 'warning',
    status: 'unresolved',
    exceptionType: 'ReferenceError',
    exceptionValue: 'process is not defined',
    weight: 300,
  },
  {
    project: 'acme-web',
    title: "RangeError: Maximum call stack size exceeded",
    culprit: 'deepCloneState(src/state/clone.ts)',
    kind: 'exception',
    level: 'fatal',
    status: 'unresolved',
    exceptionType: 'RangeError',
    exceptionValue: 'Maximum call stack size exceeded',
    weight: 180,
  },
  {
    project: 'acme-web',
    title: "Uncaught (in promise) Error: ResizeObserver loop completed with undelivered notifications",
    culprit: 'TableVirtualizer(src/components/Table.tsx)',
    kind: 'exception',
    level: 'warning',
    status: 'ignored',
    exceptionType: 'Error',
    exceptionValue: 'ResizeObserver loop completed with undelivered notifications.',
    weight: 400,
  },
  {
    project: 'acme-web',
    title: "SecurityError: Blocked a frame with origin from accessing a cross-origin frame",
    culprit: 'syncSessionIframe(src/auth/iframe.ts)',
    kind: 'exception',
    level: 'error',
    status: 'unresolved',
    exceptionType: 'SecurityError',
    exceptionValue: 'Blocked a frame with origin "https://app.acme.com" from accessing a cross-origin frame.',
    weight: 120,
  },
  {
    project: 'acme-web',
    title: "DOMException: The play() request was interrupted by a call to pause()",
    culprit: 'playNotificationSound(src/ui/sound.ts)',
    kind: 'exception',
    level: 'info',
    status: 'resolved',
    exceptionType: 'DOMException',
    exceptionValue: 'The play() request was interrupted by a call to pause().',
    weight: 150,
  },
  {
    project: 'acme-web',
    title: "Hydration failed because the initial UI does not match what was rendered on the server",
    culprit: 'LayoutRoot(src/app/layout.tsx)',
    kind: 'exception',
    level: 'error',
    status: 'regressed',
    exceptionType: 'Error',
    exceptionValue: 'Hydration failed because the initial UI does not match what was rendered on the server.',
    weight: 380,
  },
  {
    project: 'acme-web',
    title: "TypeError: Object doesn't support property or method 'replaceAll'",
    culprit: 'sanitizeMarkdown(src/utils/text.ts)',
    kind: 'exception',
    level: 'error',
    status: 'resolved',
    exceptionType: 'TypeError',
    exceptionValue: "Object doesn't support property or method 'replaceAll'",
    weight: 95,
  },
  {
    project: 'acme-web',
    title: "WebSocket connection to 'wss://app.acme.com/ws' failed: WebSocket is closed before the connection is established",
    culprit: 'LiveFeedClient(src/realtime/socket.ts)',
    kind: 'message',
    level: 'warning',
    status: 'unresolved',
    weight: 220,
  },
  {
    project: 'acme-web',
    title: "QuotaExceededError: Setting the value of 'local_telemetry_cache' exceeded the quota",
    culprit: 'persistCache(src/storage/local.ts)',
    kind: 'exception',
    level: 'warning',
    status: 'unresolved',
    exceptionType: 'QuotaExceededError',
    exceptionValue: "Setting the value of 'local_telemetry_cache' exceeded the quota.",
    weight: 70,
  },
  {
    project: 'acme-web',
    title: "TypeError: Cannot read properties of null (reading 'getBoundingClientRect')",
    culprit: 'Tooltip(src/components/Tooltip.tsx)',
    kind: 'exception',
    level: 'error',
    status: 'unresolved',
    exceptionType: 'TypeError',
    exceptionValue: "Cannot read properties of null (reading 'getBoundingClientRect')",
    weight: 260,
  },
  {
    project: 'acme-web',
    title: "InvalidStateError: An attempt was made to use an object that is not, or is no longer, usable",
    culprit: 'IndexedDBQueue(src/offline/db.ts)',
    kind: 'exception',
    level: 'error',
    status: 'unresolved',
    exceptionType: 'InvalidStateError',
    exceptionValue: 'An attempt was made to use an object that is not, or is no longer, usable.',
    weight: 85,
  },
  {
    project: 'acme-web',
    title: "Checkout payment form validation failed unexpectedly",
    culprit: 'validateForm(src/components/PaymentForm.tsx)',
    kind: 'message',
    level: 'warning',
    status: 'unresolved',
    weight: 60,
  },
  {
    project: 'acme-web',
    title: "TypeError: e.touches[0] is undefined",
    culprit: 'handleSwipeGesture(src/gestures/touch.ts)',
    kind: 'exception',
    level: 'error',
    status: 'unresolved',
    exceptionType: 'TypeError',
    exceptionValue: 'e.touches[0] is undefined',
    weight: 140,
  },
  {
    project: 'acme-web',
    title: "Debug trace: User navigation sequence timeout",
    culprit: 'RouterTracker(src/analytics/router.ts)',
    kind: 'message',
    level: 'debug',
    status: 'unresolved',
    weight: 45,
  },
  {
    project: 'acme-web',
    title: "Uncaught Error: React error boundary caught crash in ModalContainer",
    culprit: 'ModalContainer(src/components/Modal.tsx)',
    kind: 'exception',
    level: 'fatal',
    status: 'unresolved',
    exceptionType: 'Error',
    exceptionValue: 'React error boundary caught crash in ModalContainer',
    weight: 110,
  },
  {
    project: 'acme-web',
    title: "Deprecation: WebKitBlobResource error code 1",
    culprit: 'downloadExportFile(src/export/download.ts)',
    kind: 'message',
    level: 'info',
    status: 'unresolved',
    weight: 55,
  },
  {
    project: 'acme-web',
    title: "TypeError: Failed to execute 'fetch' on 'Window': Invalid URL",
    culprit: 'apiGet(src/api/base.ts)',
    kind: 'exception',
    level: 'error',
    status: 'unresolved',
    exceptionType: 'TypeError',
    exceptionValue: "Failed to execute 'fetch' on 'Window': Invalid URL",
    weight: 80,
  },
  {
    project: 'acme-web',
    title: "Unhandled rejection: Stripe card element unmounted during verification",
    culprit: 'confirmStripePayment(src/payments/stripe.ts)',
    kind: 'exception',
    level: 'error',
    status: 'unresolved',
    exceptionType: 'Error',
    exceptionValue: 'Stripe card element unmounted during verification',
    weight: 90,
  },
  {
    project: 'acme-web',
    title: "TypeError: self.crypto.subtle is undefined in insecure context",
    culprit: 'deriveKey(src/crypto/worker.ts)',
    kind: 'exception',
    level: 'error',
    status: 'resolved',
    exceptionType: 'TypeError',
    exceptionValue: 'self.crypto.subtle is undefined in insecure context',
    weight: 40,
  },
  {
    project: 'acme-web',
    title: "Cookie parsing failed: malformed session header",
    culprit: 'parseAuthCookie(src/auth/cookie.ts)',
    kind: 'message',
    level: 'warning',
    status: 'unresolved',
    weight: 65,
  },
  {
    project: 'acme-web',
    title: "Warning: High memory footprint detected in WebGL canvas",
    culprit: 'VisualizerCanvas(src/3d/canvas.tsx)',
    kind: 'message',
    level: 'warning',
    status: 'ignored',
    weight: 50,
  },

  // acme-api (15 issues)
  {
    project: 'acme-api',
    title: "PrismaClientKnownRequestError: Unique constraint failed on the fields: (`email`)",
    culprit: 'registerUser(src/services/userService.ts)',
    kind: 'exception',
    level: 'warning',
    status: 'unresolved',
    exceptionType: 'PrismaClientKnownRequestError',
    exceptionValue: 'Unique constraint failed on the fields: (`email`)',
    weight: 520,
  },
  {
    project: 'acme-api',
    title: "DatabaseLockTimeout: canceling statement due to statement timeout",
    culprit: 'executeMonthlyBilling(src/jobs/billing.ts)',
    kind: 'exception',
    level: 'error',
    status: 'unresolved',
    exceptionType: 'DatabaseLockTimeout',
    exceptionValue: 'canceling statement due to statement timeout after 30000ms',
    weight: 320,
  },
  {
    project: 'acme-api',
    title: "RedisTimeoutError: Command timed out after 5000ms",
    culprit: 'getCachedSession(src/cache/session.ts)',
    kind: 'exception',
    level: 'error',
    status: 'unresolved',
    exceptionType: 'RedisTimeoutError',
    exceptionValue: 'Command timed out after 5000ms: GET session:usr_89a12',
    weight: 290,
  },
  {
    project: 'acme-api',
    title: "JsonWebTokenError: jwt malformed",
    culprit: 'authMiddleware(src/middleware/jwt.ts)',
    kind: 'exception',
    level: 'warning',
    status: 'unresolved',
    exceptionType: 'JsonWebTokenError',
    exceptionValue: 'jwt malformed',
    weight: 410,
  },
  {
    project: 'acme-api',
    title: "StripeAPIError: Your card was declined. Request req_98a72b",
    culprit: 'createCharge(src/payments/stripeClient.ts)',
    kind: 'exception',
    level: 'error',
    status: 'unresolved',
    exceptionType: 'StripeAPIError',
    exceptionValue: 'Your card was declined. code: card_declined, decline_code: generic_decline',
    weight: 240,
  },
  {
    project: 'acme-api',
    title: "AxiosError: Request failed with status code 503 (Upstream Gateway)",
    culprit: 'forwardToInventoryService(src/proxy/inventory.ts)',
    kind: 'exception',
    level: 'fatal',
    status: 'unresolved',
    exceptionType: 'AxiosError',
    exceptionValue: 'Request failed with status code 503 (Upstream Gateway)',
    weight: 160,
  },
  {
    project: 'acme-api',
    title: "ZodError: Required at 'shippingAddress.postalCode'",
    culprit: 'validateOrder(src/validators/orderSchema.ts)',
    kind: 'exception',
    level: 'warning',
    status: 'unresolved',
    exceptionType: 'ZodError',
    exceptionValue: "Required at 'shippingAddress.postalCode'",
    weight: 190,
  },
  {
    project: 'acme-api',
    title: "UnhandledPromiseRejection: Connection terminated unexpectedly",
    culprit: 'queryDatabase(src/db/pool.ts)',
    kind: 'exception',
    level: 'fatal',
    status: 'unresolved',
    exceptionType: 'Error',
    exceptionValue: 'Connection terminated unexpectedly (client closed connection)',
    weight: 130,
  },
  {
    project: 'acme-api',
    title: "Rate limit exhausted for SendGrid API key",
    culprit: 'sendVerificationEmail(src/mail/sendgrid.ts)',
    kind: 'message',
    level: 'error',
    status: 'resolved',
    weight: 90,
  },
  {
    project: 'acme-api',
    title: "S3NoSuchBucketError: The specified bucket does not exist",
    culprit: 'uploadAttachment(src/storage/s3.ts)',
    kind: 'exception',
    level: 'fatal',
    status: 'unresolved',
    exceptionType: 'S3NoSuchBucketError',
    exceptionValue: 'The specified bucket does not exist: acme-prod-media-eu',
    weight: 70,
  },
  {
    project: 'acme-api',
    title: "TypeError: Cannot read properties of null (reading 'id')",
    culprit: 'resolveTenant(src/middleware/tenant.ts)',
    kind: 'exception',
    level: 'error',
    status: 'unresolved',
    exceptionType: 'TypeError',
    exceptionValue: "Cannot read properties of null (reading 'id')",
    weight: 180,
  },
  {
    project: 'acme-api',
    title: "Info: Bulk webhook event export initiated",
    culprit: 'exportAuditLog(src/jobs/audit.ts)',
    kind: 'message',
    level: 'info',
    status: 'unresolved',
    weight: 50,
  },
  {
    project: 'acme-api',
    title: "Debug: Slow query detected: select * from orders where status = 'pending'",
    culprit: 'logSlowQuery(src/db/profiler.ts)',
    kind: 'message',
    level: 'debug',
    status: 'unresolved',
    weight: 80,
  },
  {
    project: 'acme-api',
    title: "OpenSearchException: [circuit_breaking_exception] [parent] Data too large",
    culprit: 'searchCatalog(src/search/opensearch.ts)',
    kind: 'exception',
    level: 'fatal',
    status: 'unresolved',
    exceptionType: 'OpenSearchException',
    exceptionValue: '[circuit_breaking_exception] [parent] Data too large, data for [<transport_request>] would be [104857600/100mb]',
    weight: 60,
  },
  {
    project: 'acme-api',
    title: "CryptoError: error:06065064:digital envelope routines:EVP_DecryptFinal_ex:bad decrypt",
    culprit: 'decryptSecret(src/security/encryption.ts)',
    kind: 'exception',
    level: 'error',
    status: 'unresolved',
    exceptionType: 'CryptoError',
    exceptionValue: 'error:06065064:digital envelope routines:EVP_DecryptFinal_ex:bad decrypt',
    weight: 40,
  },
];

async function connectWithRetry(retries = 15, delayMs = 1000): Promise<pg.Client> {
  for (let i = 0; i < retries; i++) {
    const client = new pg.Client({ connectionString: DATABASE_URL });
    try {
      await client.connect();
      return client;
    } catch (err) {
      await client.end().catch(() => {});
      if (i === retries - 1) throw err;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw new Error('Failed to connect to database');
}

async function seed() {
  const client = await connectWithRetry();

  try {
    console.log('─── Starting Database Seed (Schema §9) ───\n');

    // Clean existing operational tables so seed is strictly idempotent
    await client.query(
      `TRUNCATE events, issues, issue_hourly, notifications, alert_state, dead_letter, project_minute_stats CASCADE;`
    );

    // 1. Users
    const passwordHash = await argon2.hash('password123');
    console.log('Inserting users...');
    const userRes = await client.query<{ id: string; email: string }>(
      `
      insert into users (email, name, password_hash)
      values
        ('you@fingerprint.test', 'Primary User', $1),
        ('alice@fingerprint.test', 'Alice Engineer', $1),
        ('bob@fingerprint.test', 'Bob Tech Lead', $1)
      on conflict (email) do update set password_hash = excluded.password_hash
      returning id, email;
      `,
      [passwordHash]
    );

    const usersByEmail = new Map(userRes.rows.map((u) => [u.email, u.id]));
    const primaryUserId = usersByEmail.get('you@fingerprint.test')!;
    const aliceId = usersByEmail.get('alice@fingerprint.test')!;
    const bobId = usersByEmail.get('bob@fingerprint.test')!;

    console.log('✓ Users created.');
    console.log('  Default credentials: you@fingerprint.test / password123');

    // 2. Projects
    console.log('Inserting projects...');
    const projectRes = await client.query<{ id: string; slug: string }>(
      `
      insert into projects (slug, name, platform, retention_days, event_quota_per_min, created_by)
      values
        ('acme-web', 'Acme Web Frontend', 'javascript', 30, 6000, $1),
        ('acme-api', 'Acme Backend API', 'node', 30, 6000, $1)
      on conflict (slug) do update set name = excluded.name
      returning id, slug;
      `,
      [primaryUserId]
    );

    const projectsBySlug = new Map(projectRes.rows.map((p) => [p.slug, p.id]));
    const acmeWebId = projectsBySlug.get('acme-web')!;
    const acmeApiId = projectsBySlug.get('acme-api')!;

    // 3. Project Members
    await client.query(
      `
      insert into project_members (project_id, user_id, role)
      values
        ($1, $3, 'owner'),
        ($1, $4, 'member'),
        ($1, $5, 'member'),
        ($2, $3, 'owner'),
        ($2, $4, 'member')
      on conflict do nothing;
      `,
      [acmeWebId, acmeApiId, primaryUserId, aliceId, bobId]
    );
    console.log('✓ Projects & Memberships created.');

    // 4. Project Keys (one active per project + one retired key on acme-web)
    await client.query(
      `
      insert into project_keys (project_id, key, label, retired_at, last_used_at, use_count)
      values
        ($1, 'fp_live_acmeweb_78f1a09b', 'Production Web App', null, now() - interval '2 minutes', 8412),
        ($1, 'fp_live_acmeweb_old_c4b92', 'Rotated Key (Deprecated)', now() - interval '2 hours', now() - interval '30 minutes', 1420),
        ($2, 'fp_live_acmeapi_98d3e21a', 'Production API Service', null, now() - interval '1 minute', 6120)
      on conflict (key) do nothing;
      `,
      [acmeWebId, acmeApiId]
    );
    console.log('✓ Project Ingest Keys created.');

    // 5. Releases & Artifacts
    const releaseRes = await client.query<{ id: string; version: string; project_id: string }>(
      `
      insert into releases (project_id, version, first_event_at)
      values
        ($1, 'web@1.4.2', now() - interval '15 days'),
        ($2, 'api@2.0.1', now() - interval '20 days')
      on conflict (project_id, version) do update set version = excluded.version
      returning id, version, project_id;
      `,
      [acmeWebId, acmeApiId]
    );

    const webRelease = releaseRes.rows.find((r) => r.version === 'web@1.4.2');
    if (webRelease) {
      await client.query(
        `
        insert into release_artifacts (release_id, name, kind, sha256, byte_size, storage_path)
        values
          ($1, 'app.4f2a.js.map', 'sourcemap', 'f783cb78103c80911739c9431835706981155981882d2382c7885bca3b2075a8', 285, $2)
        on conflict (release_id, name) do update set storage_path = excluded.storage_path;
        `,
        // Absolute: the worker reads storage_path as-is, and its cwd is apps/worker under npm -w
        [webRelease.id, fileURLToPath(new URL('../../../../data/artifacts/acme-web/web@1.4.2/app.4f2a.js.map', import.meta.url))]
      );
    }
    console.log('✓ Releases and Source Map Artifacts created.');

    // 6. Alert Rules
    const alertRes = await client.query<{ id: string; trigger: string }>(
      `
      insert into alert_rules (project_id, name, trigger, threshold_count, threshold_window_minutes, min_level, cooldown_minutes, webhook_url)
      values
        ($1, 'Immediate alert on new issue', 'new_issue', null, null, 'error', 30, 'http://localhost:4300/webhook'),
        ($1, 'Spike alert: 100 errors in 5 min', 'threshold', 100, 5, 'error', 15, 'http://localhost:4300/webhook'),
        ($2, 'Alert on regression', 'regression', null, null, 'error', 30, 'http://localhost:4300/webhook')
      returning id, trigger;
      `,
      [acmeWebId, acmeApiId]
    );
    const newIssueRule = alertRes.rows.find((r) => r.trigger === 'new_issue');

    // 7. Grouping Rules
    await client.query(
      `
      insert into grouping_rules (project_id, priority, match_type, match_value, fingerprint)
      values
        ($1, 10, 'message_regex', 'Connection timeout after .*', ARRAY['timeout', '{{ transaction }}']),
        ($2, 20, 'exception_type', 'DatabaseLockTimeout', ARRAY['db_lock_timeout'])
      on conflict do nothing;
      `,
      [acmeWebId, acmeApiId]
    );

    // 8. Dead Letter entries (2 rows per Schema §9)
    await client.query(
      `
      insert into dead_letter (queue, job_id, job_name, payload, error_message, error_stack, attempts, first_failed_at, last_failed_at)
      values
        ('events', 'job_dlq_001', 'process-event', '{"eventId":"ev_bad_01","message":"Corrupted stack format"}'::jsonb, 'UnrecoverableError: Malformed stack frames payload', 'Error: Malformed stack frames\\n  at processEvent (/app/worker/src/process.ts:42)', 5, now() - interval '2 days', now() - interval '2 days'),
        ('events', 'job_dlq_002', 'process-event', '{"eventId":"ev_bad_02","projectId":"00000000-0000-0000-0000-000000000000"}'::jsonb, 'UnrecoverableError: Project not found or deleted', 'Error: Project not found\\n  at resolveProject (/app/worker/src/resolve.ts:18)', 1, now() - interval '1 hour', now() - interval '1 hour')
      on conflict (queue, job_id) do nothing;
      `
    );
    console.log('✓ Alert Rules, Grouping Rules, and Dead Letter entries created.');

    // 9. Generate 40 Issues and ~8,000 Events
    console.log('Generating 40 issues and ~8,000 events across 3 months...');

    const now = new Date();
    // 3 month span: past 70 days (ensuring events fall into month - 2, month - 1, and current month)
    const startTime = new Date(now.getTime() - 70 * 24 * 60 * 60 * 1000);

    // Create realistic simulated users (hashed for user_key)
    const userKeys = Array.from({ length: 300 }, (_, i) => sha256(`user_${i + 1}`));

    // Pre-insert issues
    interface GeneratedIssue {
      id: string;
      projectId: string;
      spec: IssueSeedSpec;
      fingerprint: string;
    }

    const createdIssues: GeneratedIssue[] = [];

    for (let i = 0; i < ISSUE_SPECS.length; i++) {
      const spec = ISSUE_SPECS[i]!;
      const projectId = spec.project === 'acme-web' ? acmeWebId : acmeApiId;
      // Deterministic fingerprint based on spec title and culprit
      const fp = sha256(`fp:${spec.project}:${spec.title}:${spec.culprit}`);

      const groupingInputs = {
        type: spec.exceptionType ?? spec.kind,
        value: spec.exceptionValue ?? spec.title,
        culprit: spec.culprit,
      };

      const ignoredUntil = spec.status === 'ignored' ? new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000) : null;

      const issueInsertRes = await client.query<{ id: string }>(
        `
        insert into issues (
          project_id, fingerprint, title, culprit, kind, level, status,
          ignored_until, first_seen, last_seen, times_seen, users_affected,
          grouping_inputs, first_release, last_release
        )
        values (
          $1, $2, $3, $4, $5, $6, $7, $8,
          $9, $10, 0, 0,
          $11, $12, $13
        )
        on conflict (project_id, fingerprint) do update
          set title = excluded.title, culprit = excluded.culprit, status = excluded.status
        returning id;
        `,
        [
          projectId,
          fp,
          spec.title,
          spec.culprit,
          spec.kind,
          spec.level,
          spec.status,
          ignoredUntil ? ignoredUntil.toISOString() : null,
          startTime.toISOString(),
          now.toISOString(),
          JSON.stringify(groupingInputs),
          spec.project === 'acme-web' ? 'web@1.4.0' : 'api@2.0.0',
          spec.project === 'acme-web' ? 'web@1.4.2' : 'api@2.0.1',
        ]
      );

      createdIssues.push({
        id: issueInsertRes.rows[0]!.id,
        projectId,
        spec,
        fingerprint: fp,
      });
    }

    // Now generate ~8,000 events across these issues
    interface EventToInsert {
      projectId: string;
      issueId: string;
      receivedAt: Date;
      occurredAt: Date;
      level: string;
      release: string;
      environment: string;
      userKey: string;
      message: string | null;
      exceptionType: string | null;
      exceptionValue: string | null;
      frames: any[];
      rawFrames: any[];
      breadcrumbs: any[];
      tags: Record<string, any>;
      contexts: Record<string, any>;
      symbolicationStatus: string;
    }

    const allEvents: EventToInsert[] = [];
    const issueStats = new Map<string, { minTime: number; maxTime: number; count: number }>();

    for (const issue of createdIssues) {
      const eventCount = issue.spec.weight;
      let minT = Infinity;
      let maxT = -Infinity;

      for (let j = 0; j < eventCount; j++) {
        // Skew timestamp: more recent events are more frequent
        const timeFraction = Math.pow(Math.random(), 1.5); // Bias toward 0 (recent)
        const eventTimestamp = now.getTime() - timeFraction * (70 * 24 * 60 * 60 * 1000);
        const receivedAt = new Date(eventTimestamp);
        const occurredAt = new Date(eventTimestamp - Math.floor(Math.random() * 200 + 50));

        if (eventTimestamp < minT) minT = eventTimestamp;
        if (eventTimestamp > maxT) maxT = eventTimestamp;

        const userKey = userKeys[Math.floor(Math.random() * userKeys.length)]!;
        const isWeb = issue.spec.project === 'acme-web';

        const frames = [
          {
            function_name: 'dispatchError',
            module: isWeb ? 'vendor/framework.min.js' : 'node_modules/express/lib/router/layer.js',
            line_no: 124,
            col_no: 12,
            in_app: false,
          },
          {
            function_name: issue.spec.culprit.split('(')[0] ?? 'execute',
            module: issue.spec.culprit.match(/\((.*?)\)/)?.[1] ?? 'src/index.ts',
            line_no: Math.floor(Math.random() * 150 + 10),
            col_no: 8,
            in_app: true,
          },
        ];

        const breadcrumbs = [
          {
            timestamp: new Date(eventTimestamp - 12000).toISOString(),
            category: 'navigation',
            message: isWeb ? 'Navigated to /products' : 'GET /api/v1/orders',
            level: 'info',
          },
          {
            timestamp: new Date(eventTimestamp - 4000).toISOString(),
            category: isWeb ? 'ui.click' : 'db.query',
            message: isWeb ? 'button#submit-action clicked' : 'SELECT * FROM users WHERE id = $1',
            level: 'info',
          },
          {
            timestamp: new Date(eventTimestamp - 500).toISOString(),
            category: 'error',
            message: issue.spec.title,
            level: 'error',
          },
        ];

        const tags = isWeb
          ? {
              browser: 'Chrome 128.0.0',
              os: 'macOS 15.0',
              url: 'https://app.acme.com/dashboard',
              environment: 'production',
            }
          : {
              runtime: 'node 20.17.0',
              os: 'linux 6.6.0',
              service: 'api-gateway',
              environment: 'production',
            };

        const contexts = {
          device: { memory: '16GB', online: true },
          runtime: isWeb ? { name: 'V8', version: '12.8' } : { name: 'Node.js', version: '20.17.0' },
        };

        allEvents.push({
          projectId: issue.projectId,
          issueId: issue.id,
          receivedAt,
          occurredAt,
          level: issue.spec.level,
          release: isWeb ? 'web@1.4.2' : 'api@2.0.1',
          environment: 'production',
          userKey,
          message: issue.spec.kind === 'message' ? issue.spec.title : null,
          exceptionType: issue.spec.exceptionType ?? null,
          exceptionValue: issue.spec.exceptionValue ?? null,
          frames,
          rawFrames: frames,
          breadcrumbs,
          tags,
          contexts,
          symbolicationStatus: isWeb && Math.random() < 0.2 ? 'no_map' : 'ok',
        });
      }

      issueStats.set(issue.id, { minTime: minT, maxTime: maxT, count: eventCount });
    }

    console.log(`Generated ${allEvents.length} events in memory. Batch inserting into Postgres...`);

    // Insert events in chunks of 500
    const CHUNK_SIZE = 500;
    for (let c = 0; c < allEvents.length; c += CHUNK_SIZE) {
      const chunk = allEvents.slice(c, c + CHUNK_SIZE);
      const valuePlaceholders: string[] = [];
      const values: any[] = [];
      let idx = 1;

      for (const ev of chunk) {
        valuePlaceholders.push(
          `($${idx}, $${idx + 1}, $${idx + 2}, $${idx + 3}, $${idx + 4}, $${idx + 5}, $${idx + 6}, $${idx + 7}, $${idx + 8}, $${idx + 9}, $${idx + 10}, $${idx + 11}::jsonb, $${idx + 12}::jsonb, $${idx + 13}::jsonb, $${idx + 14}::jsonb, $${idx + 15}::jsonb, $${idx + 16})`
        );
        values.push(
          ev.projectId,
          ev.issueId,
          ev.receivedAt.toISOString(),
          ev.occurredAt.toISOString(),
          ev.level,
          ev.release,
          ev.environment,
          ev.userKey,
          ev.message,
          ev.exceptionType,
          ev.exceptionValue,
          JSON.stringify(ev.frames),
          JSON.stringify(ev.rawFrames),
          JSON.stringify(ev.breadcrumbs),
          JSON.stringify(ev.tags),
          JSON.stringify(ev.contexts),
          ev.symbolicationStatus
        );
        idx += 17;
      }

      await client.query(
        `
        insert into events (
          project_id, issue_id, received_at, occurred_at, level, release,
          environment, user_key, message, exception_type, exception_value,
          frames, raw_frames, breadcrumbs, tags, contexts, symbolication_status
        )
        values ${valuePlaceholders.join(', ')}
        `,
        values
      );
      process.stdout.write(`  Inserted ${Math.min(c + CHUNK_SIZE, allEvents.length)} / ${allEvents.length} events...\r`);
    }
    console.log(`\n✓ Inserted ${allEvents.length} events successfully.`);

    // 10. Update issue times_seen, first_seen, last_seen, and resolved_at
    console.log('Updating issue statistics (times_seen, first_seen, last_seen)...');
    for (const issue of createdIssues) {
      const stat = issueStats.get(issue.id)!;
      const firstSeen = new Date(stat.minTime);
      const lastSeen = new Date(stat.maxTime);
      // Resolved issues get resolved_at = lastSeen + 100ms
      // Regressed and unresolved get resolved_at = null
      const resolvedAt = issue.spec.status === 'resolved' ? new Date(lastSeen.getTime() + 100).toISOString() : null;

      await client.query(
        `
        update issues
        set first_seen = $1, last_seen = $2, times_seen = $3, resolved_at = $4
        where id = $5
        `,
        [firstSeen.toISOString(), lastSeen.toISOString(), stat.count, resolvedAt, issue.id]
      );
    }
    console.log('✓ Issue timestamps and counts synchronized.');

    // 11. Notifications and Alert State
    if (newIssueRule) {
      // Pick 3 issues to have received alerts
      const alertedIssues = createdIssues.slice(0, 3);
      for (const iss of alertedIssues) {
        // Insert alert_state
        await client.query(
          `
          insert into alert_state (issue_id, rule_id, last_notified_at, notify_count, suppressed_count)
          values ($1, $2, now() - interval '1 hour', 1, 14)
          on conflict (issue_id, rule_id) do update set notify_count = 1;
          `,
          [iss.id, newIssueRule.id]
        );

        // Insert notification
        await client.query(
          `
          insert into notifications (project_id, issue_id, rule_id, kind, payload, delivery_status, sent_at)
          values ($1, $2, $3, 'issue_new', $4::jsonb, 'sent', now() - interval '1 hour')
          `,
          [iss.projectId, iss.id, newIssueRule.id, JSON.stringify({ issueId: iss.id, title: iss.spec.title })]
        );
      }

      // Add one failed notification to exercise error state in UI
      const failedIssue = createdIssues[3]!;
      await client.query(
        `
        insert into alert_state (issue_id, rule_id, last_notified_at, notify_count, suppressed_count)
        values ($1, $2, now() - interval '30 minutes', 1, 5)
        on conflict (issue_id, rule_id) do update set notify_count = 1;
        `,
        [failedIssue.id, newIssueRule.id]
      );
      await client.query(
        `
        insert into notifications (project_id, issue_id, rule_id, kind, payload, delivery_status, delivery_attempts, last_error)
        values ($1, $2, $3, 'issue_new', $4::jsonb, 'failed', 3, 'Webhook endpoint returned 500 Internal Server Error')
        `,
        [failedIssue.projectId, failedIssue.id, newIssueRule.id, JSON.stringify({ issueId: failedIssue.id, title: failedIssue.spec.title })]
      );
    }
    console.log('✓ Notifications & Alert states linked.');

    // 12. Run Hourly Rollup (real code!)
    console.log('Executing real hourly rollup across event history...');
    const rollupResult = await runHourlyRollup(client, startTime, new Date(now.getTime() + 60000));
    console.log(`✓ Hourly rollups computed: ${rollupResult.rowsAffected} hour buckets populated.`);

    // 13. Recompute users_affected on issues
    console.log('Recomputing users_affected on issues...');
    const usersRecomputed = await recomputeUsersAffected(client);
    console.log(`✓ users_affected recomputed across ${usersRecomputed} issues.`);

    // 14. Run verification checks
    console.log('\nVerifying database integrity post-seed...');
    const passed = await verifyIntegrity(client);
    if (!passed) {
      throw new Error('Integrity verification failed post-seed!');
    }

    console.log('\n═══════════════════════════════════════════════════════');
    console.log('  Database seed completed successfully! 🎉');
    console.log('  - 3 Users (you@fingerprint.test / password123)');
    console.log('  - 2 Projects (acme-web, acme-api)');
    console.log('  - 40 Realistic Issues');
    console.log(`  - ${allEvents.length} Events across 3 monthly partitions`);
    console.log('  - Hourly rollups & distinct users calculated');
    console.log('═══════════════════════════════════════════════════════\n');
  } finally {
    await client.end();
  }
}

seed().catch((err) => {
  console.error('Seed script failed:', err);
  process.exit(1);
});
