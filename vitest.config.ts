import path from 'node:path';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The dashboard's `@/…` imports, so route handlers can be tested directly
  resolve: { alias: { '@': path.resolve(__dirname, 'apps/dashboard/src') } },
  test: {
    include: ['packages/*/tests/**/*.test.ts', 'apps/*/tests/**/*.test.ts'],
    globals: false,
    // Same root .env every app loads at boot (secrets such as JWT_SECRET have no defaults)
    env: loadEnv('', process.cwd(), ''),
  },
});
