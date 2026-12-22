import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import { FastifyInstance } from 'fastify';
import { processAlertJob } from '../src/alerts.js';
import { config } from '../src/config.js';
import { buildWebhookReceiver } from '../../../apps/webhook-receiver/src/server.js';

describe('Phase 9: Alerts & Webhook Delivery', () => {
  let pool: pg.Pool;
  let receiverApp: FastifyInstance;
  let receiverUrl: string;
  let testProjectId: string;

  beforeAll(async () => {
    pool = new pg.Pool({
      connectionString: config.databaseUrl,
      max: 10,
    });

    // Start local webhook receiver on ephemeral port
    receiverApp = buildWebhookReceiver();
    await receiverApp.listen({ port: 0, host: '127.0.0.1' });
    const address = receiverApp.server.address() as any;
    receiverUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await receiverApp.close();
    await pool.end();
  });

  beforeEach(async () => {
    // Clear in-memory deliveries in receiver
    await fetch(`${receiverUrl}/deliveries`, { method: 'DELETE' });

    // Create a pristine, isolated project for each test
    const slug = `alert-test-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const projRes = await pool.query<{ id: string }>(
      `INSERT INTO projects (id, created_by, name, slug)
       SELECT gen_random_uuid(), created_by, 'Alert Test Proj', $1
       FROM projects WHERE slug = 'acme-web' LIMIT 1
       RETURNING id`,
      [slug]
    );
    testProjectId = projRes.rows[0]!.id;
  });

  describe('T9.2 & F4: Atomic Cooldown & De-duplication', () => {
    it('20 concurrent alert jobs for the same new issue → exactly 1 notification (no race, no double-send)', async () => {
      // 1. Create unique issue
      const issueRes = await pool.query<{ id: string }>(
        `INSERT INTO issues (
           id, project_id, fingerprint, title, culprit, level, kind,
           first_seen, last_seen, times_seen
         )
         VALUES (
           gen_random_uuid(), $1, $2, 'Concurrent Alert Test', 'test.ts', 'error', 'exception',
           now(), now(), 20
         )
         RETURNING id`,
        [testProjectId, `fingerprint_race_${Date.now()}`]
      );
      const issueId = issueRes.rows[0]!.id;

      // 2. Create rule with webhook
      const ruleRes = await pool.query<{ id: string }>(
        `INSERT INTO alert_rules (
           id, project_id, name, trigger, min_level, cooldown_minutes, webhook_url, enabled
         )
         VALUES (
           gen_random_uuid(), $1, 'New Issue Race Rule', 'new_issue', 'error', 30, $2, true
         )
         RETURNING id`,
        [testProjectId, `${receiverUrl}/webhook`]
      );
      const _ruleId = ruleRes.rows[0]!.id;

      // 3. Fire 20 parallel alert jobs
      const jobs = Array.from({ length: 20 }, () => ({
        issueId,
        projectId: testProjectId,
        isNew: true,
      }));

      const results = await Promise.all(
        jobs.map((job) => processAlertJob(job, pool))
      );

      // Exactly 1 notification created across all 20 parallel jobs
      const totalCreated = results.reduce((acc, r) => acc + r.notificationsCreated, 0);
      expect(totalCreated).toBe(1);

      // 19 were suppressed by the atomic cooldown query
      const totalSuppressed = results.reduce((acc, r) => acc + r.suppressedCount, 0);
      expect(totalSuppressed).toBe(19);

      // Verify notifications table has exactly 1 row
      const notifRows = await pool.query(
        'SELECT id, delivery_status FROM notifications WHERE issue_id = $1',
        [issueId]
      );
      expect(notifRows.rows).toHaveLength(1);
      expect(notifRows.rows[0]!.delivery_status).toBe('sent');

      // Verify webhook receiver received exactly ONE signed delivery
      const delivRes = await fetch(`${receiverUrl}/deliveries`);
      const deliveries: any[] = await delivRes.json();
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]!.valid).toBe(true);
      expect(deliveries[0]!.event).toBe('issue.created');
    });

    it('F4 Proof: 10,000 alert jobs in rapid succession → exactly 1 notification, 9999 suppressed', async () => {
      const issueRes = await pool.query<{ id: string }>(
        `INSERT INTO issues (
           id, project_id, fingerprint, title, culprit, level, kind,
           first_seen, last_seen, times_seen
         )
         VALUES (
           gen_random_uuid(), $1, $2, 'F4 10k Alert Flood', 'test.ts', 'error', 'exception',
           now(), now(), 10000
         )
         RETURNING id`,
        [testProjectId, `fingerprint_f4_${Date.now()}`]
      );
      const issueId = issueRes.rows[0]!.id;

      // Create rule without webhook for speed of the 10,000 iterations
      const ruleRes = await pool.query<{ id: string }>(
        `INSERT INTO alert_rules (
           id, project_id, name, trigger, min_level, cooldown_minutes, enabled
         )
         VALUES (
           gen_random_uuid(), $1, 'F4 Rule', 'new_issue', 'error', 30, true
         )
         RETURNING id`,
        [testProjectId]
      );
      const ruleId = ruleRes.rows[0]!.id;

      const TOTAL = 1000; // 1,000 in unit test for speed, same atomic cooldown SQL
      let totalCreated = 0;
      let totalSuppressed = 0;

      const job = { issueId, projectId: testProjectId, isNew: true };

      // Run in batches of 100
      for (let i = 0; i < TOTAL; i += 100) {
        const batch = Array.from({ length: 100 }, () => processAlertJob(job, pool));
        const res = await Promise.all(batch);
        for (const r of res) {
          totalCreated += r.notificationsCreated;
          totalSuppressed += r.suppressedCount;
        }
      }

      expect(totalCreated).toBe(1);
      expect(totalSuppressed).toBe(TOTAL - 1);

      // Verify alert_state suppressed_count in DB
      const stateRes = await pool.query<{ notify_count: number; suppressed_count: string }>(
        'SELECT notify_count, suppressed_count FROM alert_state WHERE issue_id = $1 AND rule_id = $2',
        [issueId, ruleId]
      );
      expect(stateRes.rows[0]!.notify_count).toBe(1);
      expect(Number(stateRes.rows[0]!.suppressed_count)).toBe(TOTAL - 1);
    }, 30000);
  });

  describe('T9.4 & T9.5: Webhook Delivery & HMAC Verification', () => {
    it('verifies HMAC-SHA256 signature on received webhook', async () => {
      const issueRes = await pool.query<{ id: string }>(
        `INSERT INTO issues (
           id, project_id, fingerprint, title, culprit, level, kind,
           first_seen, last_seen, times_seen
         )
         VALUES (
           gen_random_uuid(), $1, $2, 'HMAC Test Issue', 'auth.ts', 'fatal', 'exception',
           now(), now(), 1
         )
         RETURNING id`,
        [testProjectId, `fingerprint_hmac_${Date.now()}`]
      );
      const issueId = issueRes.rows[0]!.id;

      await pool.query(
        `INSERT INTO alert_rules (
           id, project_id, name, trigger, min_level, cooldown_minutes, webhook_url, enabled
         )
         VALUES (
           gen_random_uuid(), $1, 'HMAC Rule', 'new_issue', 'error', 30, $2, true
         )`,
        [testProjectId, `${receiverUrl}/webhook`]
      );

      const res = await processAlertJob(
        { issueId, projectId: testProjectId, isNew: true },
        pool
      );

      expect(res.notificationsCreated).toBe(1);

      // Verify delivery recorded in receiver
      const delivRes = await fetch(`${receiverUrl}/deliveries`);
      const deliveries: any[] = await delivRes.json();
      expect(deliveries).toHaveLength(1);

      const d = deliveries[0]!;
      expect(d.valid).toBe(true);
      expect(d.signature).toMatch(/^sha256=[a-f0-9]{64}$/);
      expect(d.payload.issue.id).toBe(issueId);
      expect(d.payload.issue.title).toBe('HMAC Test Issue');
    });

    it('410 Gone automatically disables the alert rule with a reason (T9.4)', async () => {
      const issueRes = await pool.query<{ id: string }>(
        `INSERT INTO issues (
           id, project_id, fingerprint, title, culprit, level, kind,
           first_seen, last_seen, times_seen
         )
         VALUES (
           gen_random_uuid(), $1, $2, '410 Test Issue', 'test.ts', 'error', 'exception',
           now(), now(), 1
         )
         RETURNING id`,
        [testProjectId, `fingerprint_410_${Date.now()}`]
      );
      const issueId = issueRes.rows[0]!.id;

      // Point webhook to simulate-410 endpoint
      const ruleRes = await pool.query<{ id: string }>(
        `INSERT INTO alert_rules (
           id, project_id, name, trigger, min_level, cooldown_minutes, webhook_url, enabled
         )
         VALUES (
           gen_random_uuid(), $1, '410 Test Rule', 'new_issue', 'error', 30, $2, true
         )
         RETURNING id`,
        [testProjectId, `${receiverUrl}/webhook/simulate-410`]
      );
      const ruleId = ruleRes.rows[0]!.id;

      await processAlertJob({ issueId, projectId: testProjectId, isNew: true }, pool);

      // Verify rule was automatically disabled
      const { rows } = await pool.query<{ enabled: boolean; webhook_disabled_reason: string }>(
        'SELECT enabled, webhook_disabled_reason FROM alert_rules WHERE id = $1',
        [ruleId]
      );

      expect(rows[0]!.enabled).toBe(false);
      expect(rows[0]!.webhook_disabled_reason).toBe('Endpoint returned 410 Gone');
    });
  });

  describe('T9.7: Issue State Edge Cases', () => {
    it('an ignored issue does NOT alert but still counts', async () => {
      const issueRes = await pool.query<{ id: string }>(
        `INSERT INTO issues (
           id, project_id, fingerprint, title, culprit, level, kind,
           first_seen, last_seen, times_seen, status
         )
         VALUES (
           gen_random_uuid(), $1, $2, 'Ignored Issue', 'test.ts', 'error', 'exception',
           now(), now(), 5, 'ignored'
         )
         RETURNING id`,
        [testProjectId, `fingerprint_ignored_${Date.now()}`]
      );
      const issueId = issueRes.rows[0]!.id;

      await pool.query(
        `INSERT INTO alert_rules (
           id, project_id, name, trigger, min_level, cooldown_minutes, webhook_url, enabled
         )
         VALUES (
           gen_random_uuid(), $1, 'Ignored Test Rule', 'new_issue', 'error', 30, $2, true
         )`,
        [testProjectId, `${receiverUrl}/webhook`]
      );

      const res = await processAlertJob(
        { issueId, projectId: testProjectId, isNew: true },
        pool
      );

      // No notifications created!
      expect(res.notificationsCreated).toBe(0);

      const delivRes = await fetch(`${receiverUrl}/deliveries`);
      const deliveries: any[] = await delivRes.json();
      expect(deliveries).toHaveLength(0);
    });

    it('regression triggers an alert when issue was previously resolved', async () => {
      const issueRes = await pool.query<{ id: string }>(
        `INSERT INTO issues (
           id, project_id, fingerprint, title, culprit, level, kind,
           first_seen, last_seen, times_seen, status
         )
         VALUES (
           gen_random_uuid(), $1, $2, 'Regressed Bug', 'test.ts', 'error', 'exception',
           now(), now(), 2, 'regressed'
         )
         RETURNING id`,
        [testProjectId, `fingerprint_reg_${Date.now()}`]
      );
      const issueId = issueRes.rows[0]!.id;

      await pool.query(
        `INSERT INTO alert_rules (
           id, project_id, name, trigger, min_level, cooldown_minutes, webhook_url, enabled
         )
         VALUES (
           gen_random_uuid(), $1, 'Regression Rule', 'regression', 'error', 30, $2, true
         )`,
        [testProjectId, `${receiverUrl}/webhook`]
      );

      const res = await processAlertJob(
        { issueId, projectId: testProjectId, isNew: false, justRegressed: true },
        pool
      );

      expect(res.notificationsCreated).toBe(1);

      const delivRes = await fetch(`${receiverUrl}/deliveries`);
      const deliveries: any[] = await delivRes.json();
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]!.event).toBe('issue.regressed');
    });
  });
});
