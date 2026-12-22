import dotenv from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Load the repo-root .env by path: npm workspace scripts run with cwd = this app's folder,
// where there is no .env, so a cwd-relative load silently fell back to the defaults.
dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env') });
dotenv.config({ path: resolve(process.cwd(), '.env') });
dotenv.config();

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required (see .env.example)`);
  return value;
}

export interface WorkerConfig {
  redisUrl: string;
  databaseUrl: string;
  concurrency: number;
  jobAttempts: number;
  artifactDir: string;
  sourcemapCacheSize: number;
  alertCooldownMinutes: number;
  webhookSigningSecret: string;
}

export const config: WorkerConfig = {
  redisUrl: process.env['REDIS_URL'] ?? 'redis://localhost:6381',
  databaseUrl:
    process.env['DATABASE_URL'] ?? 'postgres://fp:fp@localhost:5435/fingerprint',
  concurrency: parseInt(process.env['WORKER_CONCURRENCY'] ?? '10', 10),
  jobAttempts: parseInt(process.env['JOB_ATTEMPTS'] ?? '5', 10),
  artifactDir: process.env['ARTIFACT_DIR'] ?? './data/artifacts',
  sourcemapCacheSize: parseInt(process.env['SOURCEMAP_CACHE_SIZE'] ?? '20', 10),
  alertCooldownMinutes: parseInt(process.env['ALERT_COOLDOWN_MINUTES'] ?? '30', 10),
  webhookSigningSecret: requireEnv('WEBHOOK_SIGNING_SECRET'),
};
