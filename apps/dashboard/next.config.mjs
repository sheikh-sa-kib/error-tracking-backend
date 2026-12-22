import nextEnv from '@next/env'; // CommonJS: no named ESM exports
import { fileURLToPath } from 'node:url';

// Next reads .env only from apps/dashboard; the project's .env lives at the monorepo root.
// forceReload: Next has already loaded (and cached) the env for apps/dashboard by now.
nextEnv.loadEnvConfig(
  fileURLToPath(new URL('../..', import.meta.url)),
  process.env.NODE_ENV !== 'production',
  undefined,
  true
);

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: 'standalone',
  // Trace from the monorepo root so the standalone server includes workspace packages
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  serverExternalPackages: ['argon2', 'pg', 'bullmq', 'ioredis'],
};

export default nextConfig;
