// ─── Alerts & Notification Engine (Phase 9 / T9.2 - T9.4) ───
// Atomic conditional-upsert cooldown (Schema §3.8), threshold evaluation,
// HMAC-SHA256 signed webhook delivery with 3 retries, and 410 Gone auto-disable.

import { isPublicHttpsUrl } from './public-url.js';
import * as crypto from 'node:crypto';
import type { Pool } from 'pg';
import { config } from './config.js';

export interface AlertJobData {
  issueId: string;
  projectId: string;
  isNew?: boolean;
  justRegressed?: boolean;
}

export interface AlertRuleRow {
  id: string;
  name: string;
  trigger: 'new_issue' | 'regression' | 'threshold';
  threshold_count: number | null;
  threshold_window_minutes: number | null;
  min_level: string;
  cooldown_minutes: number;
  webhook_url: string | null;
}

const LEVEL_SEVERITY: Record<string, number> = {
  debug: 0,
  info: 1,
  warning: 2,
  error: 3,
  fatal: 4,
};

export async function processAlertJob(
  jobData: AlertJobData,
  pool: Pool,
  signingSecret = config.webhookSigningSecret
): Promise<{ notificationsCreated: number; suppressedCount: number }> {
  // 1. Fetch issue details
  const { rows: issueRows } = await pool.query<{
    id: string;
    status: string;
    title: string;
    culprit: string;
    level: string;
    times_seen: number;
  }>(
    `SELECT id, status, title, culprit, level, times_seen
     FROM issues
     WHERE id = $1
     LIMIT 1`,
    [jobData.issueId]
  );

  const issue = issueRows[0];
  if (!issue) return { notificationsCreated: 0, suppressedCount: 0 };

  // T9.7: Ignored issue does not alert but still counts
  if (issue.status === 'ignored') {
    return { notificationsCreated: 0, suppressedCount: 0 };
  }

  // 2. Fetch active rules for the project
  const { rows: rules } = await pool.query<AlertRuleRow>(
    `SELECT id, name, trigger, threshold_count, threshold_window_minutes,
            min_level, cooldown_minutes, webhook_url
     FROM alert_rules
     WHERE project_id = $1 AND enabled = true`,
    [jobData.projectId]
  );

  if (rules.length === 0) {
    return { notificationsCreated: 0, suppressedCount: 0 };
  }

  let notificationsCreated = 0;
  let suppressedCount = 0;

  for (const rule of rules) {
    // Check level severity
    const issueLevel = LEVEL_SEVERITY[issue.level] ?? 3;
    const ruleMinLevel = LEVEL_SEVERITY[rule.min_level] ?? 3;
    if (issueLevel < ruleMinLevel) {
      continue;
    }

    // Check trigger condition
    let matches = false;
    let eventType = 'issue.created';
    let notificationKind: 'issue_new' | 'issue_regressed' | 'issue_threshold' = 'issue_new';

    if (rule.trigger === 'new_issue' && jobData.isNew) {
      matches = true;
      eventType = 'issue.created';
      notificationKind = 'issue_new';
    } else if (rule.trigger === 'regression' && jobData.justRegressed) {
      matches = true;
      eventType = 'issue.regressed';
      notificationKind = 'issue_regressed';
    } else if (
      rule.trigger === 'threshold' &&
      rule.threshold_count &&
      rule.threshold_window_minutes
    ) {
      // T9.3: Threshold evaluation
      const { rows: countRows } = await pool.query<{ count: string }>(
        `SELECT count(*) as count FROM events
         WHERE issue_id = $1 AND received_at >= now() - make_interval(mins => $2)`,
        [issue.id, rule.threshold_window_minutes]
      );
      const recentCount = parseInt(countRows[0]?.count ?? '0', 10);
      if (recentCount >= rule.threshold_count) {
        matches = true;
        eventType = 'issue.threshold';
        notificationKind = 'issue_threshold';
      }
    }

    if (!matches) continue;

    // 3. Conditional-upsert cooldown check (Schema §3.8)
    const cooldownMins = rule.cooldown_minutes || 30;
    const cooldownUpsertSql = `
      INSERT INTO alert_state (issue_id, rule_id, last_notified_at, notify_count, suppressed_count)
      VALUES ($1, $2, now(), 1, 0)
      ON CONFLICT (issue_id, rule_id) DO UPDATE
        SET last_notified_at = now(),
            notify_count     = alert_state.notify_count + 1
        WHERE alert_state.last_notified_at IS NULL
           OR alert_state.last_notified_at < now() - make_interval(mins => $3)
      RETURNING notify_count;
    `;

    const cooldownResult = await pool.query<{ notify_count: number }>(cooldownUpsertSql, [
      issue.id,
      rule.id,
      cooldownMins,
    ]);

    // Zero rows returned = still in cooldown
    if (cooldownResult.rowCount === 0) {
      suppressedCount++;
      await pool.query(
        `INSERT INTO alert_state (issue_id, rule_id, last_notified_at, notify_count, suppressed_count)
         VALUES ($1, $2, null, 0, 1)
         ON CONFLICT (issue_id, rule_id) DO UPDATE
           SET suppressed_count = alert_state.suppressed_count + 1`,
        [issue.id, rule.id]
      );
      continue;
    }

    const notifyCount = cooldownResult.rows[0]?.notify_count ?? 1;

    // 4. Cooldown passed -> Record Notification
    const payload = {
      event: eventType,
      rule: { id: rule.id, name: rule.name },
      issue: {
        id: issue.id,
        title: issue.title,
        culprit: issue.culprit,
        level: issue.level,
        times_seen: issue.times_seen,
      },
      notify_count: notifyCount,
      timestamp: new Date().toISOString(),
    };

    const hasWebhook = Boolean(rule.webhook_url);
    const initialStatus = hasWebhook ? 'pending' : 'skipped_no_webhook';

    const { rows: notifRows } = await pool.query<{ id: string }>(
      `INSERT INTO notifications (
         id, project_id, issue_id, rule_id, kind, payload, delivery_status
       )
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5::jsonb, $6)
       RETURNING id`,
      [jobData.projectId, issue.id, rule.id, notificationKind, JSON.stringify(payload), initialStatus]
    );

    const notificationId = notifRows[0]!.id;
    notificationsCreated++;

    // 5. T9.4: Deliver Webhook if URL present
    if (hasWebhook && rule.webhook_url) {
      await deliverWebhook(
        notificationId,
        rule.webhook_url,
        payload,
        rule.id,
        signingSecret,
        pool
      );
    }
  }

  return { notificationsCreated, suppressedCount };
}

export async function deliverWebhook(
  notificationId: string,
  webhookUrl: string,
  payload: any,
  ruleId: string,
  secret: string,
  pool: Pool
): Promise<boolean> {
  const bodyStr = JSON.stringify(payload);
  const signature =
    'sha256=' + crypto.createHmac('sha256', secret).update(bodyStr).digest('hex');

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Fingerprint-Event': payload.event || 'issue.created',
    'X-Fingerprint-Signature': signature,
    'X-Fingerprint-Delivery': notificationId,
  };

  let attempts = 0;
  let lastError = '';

  // Users choose this URL, so in production it must not point into the host's own network
  const allowed = process.env['NODE_ENV'] !== 'production' || (await isPublicHttpsUrl(webhookUrl));
  if (!allowed) lastError = 'Webhook URL must be a public https address';

  for (let attempt = 1; allowed && attempt <= 3; attempt++) {
    attempts = attempt;
    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers,
        body: bodyStr,
        redirect: 'manual', // a redirect could lead back to a private address
        signal: AbortSignal.timeout(10_000), // a hanging endpoint must not stall the alert worker
      });

      if (res.ok) {
        // Success
        await pool.query(
          `UPDATE notifications
           SET delivery_status = 'sent',
               delivery_attempts = $1,
               sent_at = now(),
               last_error = NULL
           WHERE id = $2`,
          [attempts, notificationId]
        );
        return true;
      }

      if (res.status === 410) {
        // T9.4: 410 Gone -> Disable rule with a reason
        await pool.query(
          `UPDATE alert_rules
           SET enabled = false,
               webhook_disabled_reason = 'Endpoint returned 410 Gone'
           WHERE id = $1`,
          [ruleId]
        );

        await pool.query(
          `UPDATE notifications
           SET delivery_status = 'failed',
               delivery_attempts = $1,
               last_error = '410 Gone: Webhook endpoint permanently disabled'
           WHERE id = $2`,
          [attempts, notificationId]
        );
        return false;
      }

      lastError = `HTTP ${res.status}: ${res.statusText}`;
    } catch (err: any) {
      lastError = err.message || String(err);
    }

    if (attempt < 3) {
      // Exponential backoff
      await new Promise((r) => setTimeout(r, attempt * 300));
    }
  }

  // All 3 attempts failed
  await pool.query(
    `UPDATE notifications
     SET delivery_status = 'failed',
         delivery_attempts = $1,
         last_error = $2
     WHERE id = $3`,
    [attempts, lastError, notificationId]
  );

  return false;
}
