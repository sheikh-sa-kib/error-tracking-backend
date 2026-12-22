// ─── Rollup Functions ───
// Maintained by the rollup job every minute, and called during database seeding.
// Idempotently rolls up raw events into issue_hourly and updates users_affected on issues.

import type { Client, Pool } from 'pg';

export interface RollupResult {
  rowsAffected: number;
}

/**
 * Recomputes whole hours idempotently into issue_hourly.
 * @param client Postgres client or pool
 * @param fromDate Start timestamp (inclusive)
 * @param toDate End timestamp (exclusive)
 */
export async function runHourlyRollup(
  client: Client | Pool,
  fromDate: Date,
  toDate: Date
): Promise<RollupResult> {
  const result = await client.query(
    `
    insert into issue_hourly (issue_id, hour, count, users)
    select issue_id, date_trunc('hour', received_at) as hour, count(*)::int as count, count(distinct user_key)::int as users
    from events
    where received_at >= $1 and received_at < $2
    group by 1, 2
    on conflict (issue_id, hour) do update
      set count = excluded.count, users = excluded.users;
    `,
    [fromDate.toISOString(), toDate.toISOString()]
  );

  return { rowsAffected: result.rowCount ?? 0 };
}

/**
 * Recomputes users_affected on issues for recent events (past 30 days).
 * @param client Postgres client or pool
 * @param issueIds Optional list of issue IDs to recompute for, or all if omitted
 */
export async function recomputeUsersAffected(
  client: Client | Pool,
  issueIds?: string[]
): Promise<number> {
  const result = await client.query(
    `
    update issues i
    set users_affected = coalesce(x.c, 0)
    from (
      select issue_id, count(distinct user_key)::int as c
      from events
      where ($1::uuid[] is null or issue_id = any($1::uuid[]))
        and user_key is not null
        and received_at >= now() - interval '30 days'
      group by issue_id
    ) x
    where i.id = x.issue_id and i.users_affected <> coalesce(x.c, 0);
    `,
    [issueIds && issueIds.length > 0 ? issueIds : null]
  );

  return result.rowCount ?? 0;
}
