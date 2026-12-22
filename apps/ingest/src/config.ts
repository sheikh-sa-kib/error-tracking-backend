import dotenv from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Load the repo-root .env by path: npm workspace scripts run with cwd = this app's folder,
// where there is no .env, so a cwd-relative load silently fell back to the defaults.
dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env') });
// Load root .env if running from workspace
dotenv.config({ path: resolve(process.cwd(), '.env') });
dotenv.config();

export interface IngestConfig {
  port: number;
  host: string;
  redisUrl: string;
  databaseUrl: string;
  maxBodyBytes: number;
  defaultRatePerMin: number;
  projectCacheTtlS: number;
  samplingTier1Depth: number;
  samplingTier2Depth: number;
  samplingTier3Depth: number;
}

export const config: IngestConfig = {
  port: parseInt(process.env['PORT'] ?? '4200', 10),
  host: process.env['HOST'] ?? '0.0.0.0',
  redisUrl: process.env['REDIS_URL'] ?? 'redis://localhost:6381',
  databaseUrl:
    process.env['DATABASE_URL'] ?? 'postgres://fp:fp@localhost:5435/fingerprint',
  maxBodyBytes: parseInt(process.env['INGEST_MAX_BODY_BYTES'] ?? '200000', 10),
  defaultRatePerMin: parseInt(process.env['INGEST_RATE_PER_MIN'] ?? '6000', 10),
  projectCacheTtlS: parseInt(process.env['PROJECT_CACHE_TTL_S'] ?? '60', 10),
  samplingTier1Depth: parseInt(process.env['SAMPLING_TIER1_DEPTH'] ?? '5000', 10),
  samplingTier2Depth: parseInt(process.env['SAMPLING_TIER2_DEPTH'] ?? '20000', 10),
  samplingTier3Depth: parseInt(process.env['SAMPLING_TIER3_DEPTH'] ?? '50000', 10),
};
