// ─── Database Integrity Verification Script ───
// Runs the 8 schema integrity checks from Schema.md §10.
// Exits with code 0 if all checks pass, or 1 if any check fails.

import pg from 'pg';

const DATABASE_URL =
  process.env['DATABASE_URL'] ?? 'postgres://fp:fp@localhost:5435/fingerprint';

interface CheckResult {
  name: string;
  passed: boolean;
  details?: string;
}

export async function verifyIntegrity(client: pg.Client): Promise<boolean> {
  const checks: CheckResult[] = [];

  // Check 1: No duplicate issues for a fingerprint (core de-duplication invariant)
  const res1 = await client.query(`
    select project_id, fingerprint, count(*) as count
    from issues
    group by 1, 2
    having count(*) > 1;
  `);
  checks.push({
    name: '1. No duplicate issues for a fingerprint',
    passed: res1.rowCount === 0,
    details: res1.rowCount ? `Found ${res1.rowCount} duplicate issue groups` : undefined,
  });

  // Check 2: times_seen is never below the number of retained events
  const res2 = await client.query(`
    select i.id, i.times_seen, count(e.id) as actual_events
    from issues i
    join events e on e.issue_id = i.id
    group by i.id, i.times_seen
    having i.times_seen < count(e.id);
  `);
  checks.push({
    name: '2. times_seen is never below retained event count',
    passed: res2.rowCount === 0,
    details: res2.rowCount ? `Found ${res2.rowCount} issues with times_seen < count(events)` : undefined,
  });

  // Check 3: Every event points at an issue in the same project
  const res3 = await client.query(`
    select e.id
    from events e
    join issues i on i.id = e.issue_id
    where i.project_id <> e.project_id
    limit 10;
  `);
  checks.push({
    name: '3. Every event points at an issue in the same project',
    passed: res3.rowCount === 0,
    details: res3.rowCount ? `Found ${res3.rowCount} mismatched events` : undefined,
  });

  // Check 4: first_seen <= last_seen
  const res4 = await client.query(`
    select id
    from issues
    where first_seen > last_seen;
  `);
  checks.push({
    name: '4. first_seen <= last_seen on all issues',
    passed: res4.rowCount === 0,
    details: res4.rowCount ? `Found ${res4.rowCount} issues with first_seen > last_seen` : undefined,
  });

  // Check 5: No rows in the default partition (events_overflow)
  const res5 = await client.query<{ count: string }>(`
    select count(*) as count from events_overflow;
  `);
  const overflowCount = parseInt(res5.rows[0]?.count ?? '0', 10);
  checks.push({
    name: '5. No rows in the default overflow partition',
    passed: overflowCount === 0,
    details: overflowCount > 0 ? `events_overflow has ${overflowCount} rows` : undefined,
  });

  // Check 6: Resolved issues have resolved_at; regressed ones do not
  const res6 = await client.query(`
    select id, status, resolved_at
    from issues
    where (status = 'resolved') <> (resolved_at is not null);
  `);
  checks.push({
    name: '6. Resolved issues have resolved_at; regressed/unresolved do not',
    passed: res6.rowCount === 0,
    details: res6.rowCount ? `Found ${res6.rowCount} issues violating resolved_at consistency` : undefined,
  });

  // Check 7: alert_state never claims more notifications than exist
  const res7 = await client.query(`
    select a.issue_id, a.rule_id, a.notify_count, count(n.id) as actual_notifications
    from alert_state a
    left join notifications n on n.issue_id = a.issue_id and n.rule_id = a.rule_id
    group by 1, 2, 3
    having a.notify_count < count(n.id);
  `);
  checks.push({
    name: '7. alert_state never claims more notifications than exist',
    passed: res7.rowCount === 0,
    details: res7.rowCount ? `Found ${res7.rowCount} inconsistent alert_state rows` : undefined,
  });

  // Check 8: Every partition that should exist, exists (next month included)
  const res8 = await client.query<{ missing_partition: string }>(`
    select to_char(d, 'YYYY_MM') as missing_partition
    from generate_series(
      date_trunc('month', now()) - interval '2 months',
      date_trunc('month', now()) + interval '1 month',
      '1 month'::interval
    ) d
    where not exists (
      select 1 from pg_class where relname = 'events_' || to_char(d, 'YYYY_MM')
    );
  `);
  checks.push({
    name: '8. All expected partitions exist (including next month)',
    passed: res8.rowCount === 0,
    details: res8.rowCount ? `Missing partitions: ${res8.rows.map((r) => r.missing_partition).join(', ')}` : undefined,
  });

  // Print results
  console.log('\n─── Database Integrity Checks (Schema §10) ───\n');
  let allPassed = true;
  for (const check of checks) {
    if (check.passed) {
      console.log(`  ✓ ${check.name}`);
    } else {
      console.error(`  ✗ ${check.name}: ${check.details}`);
      allPassed = false;
    }
  }
  console.log('');

  return allPassed;
}

async function main() {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();

  try {
    const success = await verifyIntegrity(client);
    if (!success) {
      console.error('Integrity verification FAILED.');
      process.exit(1);
    }
    console.log('All 8 database integrity checks passed! ✅');
  } finally {
    await client.end();
  }
}

// Run CLI if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('Verification error:', err);
    process.exit(1);
  });
}
