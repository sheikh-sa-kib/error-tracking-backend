// ─── Migration Runner ───
// Reads SQL files from the migrations directory and applies them in order.
// Tracks applied migrations in the schema_migrations table.

import { readdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, 'migrations');

const DATABASE_URL =
  process.env['DATABASE_URL'] ?? 'postgres://fp:fp@localhost:5435/fingerprint';

async function ensureMigrationTable(client: pg.Client): Promise<void> {
  await client.query(`
    create table if not exists schema_migrations (
      version text primary key,
      applied_at timestamptz not null default now()
    );
  `);
}

async function getAppliedMigrations(client: pg.Client): Promise<Set<string>> {
  const { rows } = await client.query<{ version: string }>(
    'select version from schema_migrations order by version'
  );
  return new Set(rows.map((r) => r.version));
}

async function getMigrationFiles(): Promise<string[]> {
  const files = await readdir(MIGRATIONS_DIR);
  return files
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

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

async function runUp(): Promise<void> {
  const client = await connectWithRetry();

  try {
    await ensureMigrationTable(client);
    const applied = await getAppliedMigrations(client);
    const files = await getMigrationFiles();

    let count = 0;
    for (const file of files) {
      const version = file.replace('.sql', '');
      if (applied.has(version)) {
        continue;
      }

      const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf-8');
      console.log(`Applying migration: ${file}`);

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          [version]
        );
        await client.query('COMMIT');
        count++;
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (count === 0) {
      console.log('All migrations already applied.');
    } else {
      console.log(`Applied ${count} migration(s).`);
    }
  } finally {
    await client.end();
  }
}

async function runDown(): Promise<void> {
  const client = await connectWithRetry();

  try {
    // Drop all tables in reverse dependency order
    console.log('Dropping all tables...');
    await client.query(`
      DROP TABLE IF EXISTS dead_letter CASCADE;
      DROP TABLE IF EXISTS project_minute_stats CASCADE;
      DROP TABLE IF EXISTS notifications CASCADE;
      DROP TABLE IF EXISTS alert_state CASCADE;
      DROP TABLE IF EXISTS alert_rules CASCADE;
      DROP TABLE IF EXISTS grouping_rules CASCADE;
      DROP TABLE IF EXISTS release_artifacts CASCADE;
      DROP TABLE IF EXISTS releases CASCADE;
      DROP TABLE IF EXISTS issue_hourly CASCADE;
      DROP TABLE IF EXISTS events CASCADE;
      DROP TABLE IF EXISTS events_overflow CASCADE;
      DROP TABLE IF EXISTS issues CASCADE;
      DROP TABLE IF EXISTS project_keys CASCADE;
      DROP TABLE IF EXISTS project_members CASCADE;
      DROP TABLE IF EXISTS projects CASCADE;
      DROP TABLE IF EXISTS users CASCADE;
      DROP TABLE IF EXISTS schema_migrations CASCADE;
      DROP FUNCTION IF EXISTS create_month_partition(date) CASCADE;
      DROP FUNCTION IF EXISTS drop_old_partitions(integer) CASCADE;
    `);
    console.log('All tables dropped.');
  } finally {
    await client.end();
  }
}

// CLI entry point
const command = process.argv[2];
if (command === 'down') {
  runDown().catch((err) => {
    console.error('Migration down failed:', err);
    process.exit(1);
  });
} else {
  runUp().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
