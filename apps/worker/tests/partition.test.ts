import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';

const DATABASE_URL =
  process.env['DATABASE_URL'] ?? 'postgres://fp:fp@localhost:5435/fingerprint';

describe('Partition Helpers (T2.3)', () => {
  let client: pg.Client;

  beforeAll(async () => {
    client = new pg.Client({ connectionString: DATABASE_URL });
    await client.connect();
  });

  afterAll(async () => {
    // Clean up test partition
    await client.query('DROP TABLE IF EXISTS events_2028_12 CASCADE;');
    await client.end();
  });

  it('create_month_partition creates partition and is idempotent when called twice', async () => {
    const testDate = '2028-12-01';
    const tableName = 'events_2028_12';

    // Ensure it does not exist prior to test
    await client.query(`DROP TABLE IF EXISTS ${tableName} CASCADE;`);

    // First call: creates partition
    await client.query('SELECT create_month_partition($1::date)', [testDate]);

    const res1 = await client.query<{ exists: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_class WHERE relname = $1) as exists`,
      [tableName]
    );
    expect(res1.rows[0]?.exists).toBe(true);

    // Second call: idempotent, must not throw
    await expect(
      client.query('SELECT create_month_partition($1::date)', [testDate])
    ).resolves.not.toThrow();

    const res2 = await client.query<{ exists: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_class WHERE relname = $1) as exists`,
      [tableName]
    );
    expect(res2.rows[0]?.exists).toBe(true);
  });

  it('drop_old_partitions executes without error', async () => {
    // Calling with high retention days ensures no active partitions are removed
    await expect(
      client.query('SELECT drop_old_partitions(99999)')
    ).resolves.not.toThrow();
  });
});
