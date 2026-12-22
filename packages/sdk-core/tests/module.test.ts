import { describe, it, expect } from 'vitest';
import { normalizeModule } from '../src/module.js';

describe('normalizeModule', () => {
  it('strips CDN origin and content hash', () => {
    expect(normalizeModule('https://cdn.app.com/static/js/app.4f2a9b.js'))
      .toBe('app.js');
  });

  it('trims to a known root marker (src/)', () => {
    expect(normalizeModule('/var/www/releases/2026-09-14/src/routes/user.js'))
      .toBe('src/routes/user.js');
  });

  it('trims to app/ marker', () => {
    expect(normalizeModule('/deploy/v42/app/models/user.ts'))
      .toBe('app/models/user.ts');
  });

  it('handles webpack paths', () => {
    expect(normalizeModule('webpack:///./src/components/App.tsx'))
      .toBe('src/components/App.tsx');
  });

  it('handles Vite paths with content hashes', () => {
    expect(normalizeModule('https://app.com/assets/main-a1b2c3d4.js'))
      .toBe('main.js');
  });

  it('handles paths with dated deploy directories', () => {
    expect(normalizeModule('/releases/2026-09-14T10:30:00/src/index.js'))
      .toBe('src/index.js');
  });

  it('handles Next.js _next/static paths', () => {
    expect(normalizeModule('https://app.com/_next/static/chunks/app/layout-a1b2c3d4.js'))
      .toBe('app/layout.js');
  });

  it('returns basename when no root marker found', () => {
    expect(normalizeModule('/some/random/deep/path/utils.js'))
      .toBe('utils.js');
  });

  it('returns ? for empty string', () => {
    expect(normalizeModule('')).toBe('?');
  });

  it('handles plain filename without a path', () => {
    expect(normalizeModule('index.js')).toBe('index.js');
  });

  it('strips multiple content hashes', () => {
    expect(normalizeModule('https://cdn.app.com/js/chunk-vendors.a1b2c3d4.e5f6a7b8.js'))
      .toBe('chunk-vendors.js');
  });
});
