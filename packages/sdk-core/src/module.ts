// ─── Module Name Normalisation ───
// Turns full file URLs/paths into stable, human-readable module names.
//
// "https://cdn.app.com/static/js/app.4f2a9b.js" → "app.js"
// "/var/www/releases/2026-09-14/src/routes/user.js" → "src/routes/user.js"
//
// Without this, every deploy to a new directory or every build with a new
// content hash creates new issues — a bug real trackers have shipped.

/** Known root markers: if the path contains one of these, trim everything before it */
const ROOT_MARKERS = ['src/', 'app/', 'pages/', 'lib/', 'components/', 'routes/', 'api/'];

/** Content hash patterns: 6+ hex chars preceded by a dot or hyphen */
const CONTENT_HASH_RE = /[.-][0-9a-f]{6,}\./gi;

/**
 * Normalise a filename/module path to a stable form suitable for fingerprinting.
 *
 * Steps:
 * 1. Strip URL origin (protocol + host)
 * 2. Strip content hashes (e.g. app.4f2a9b.js → app.js)
 * 3. Trim to a known root marker (src/, app/, etc.)
 * 4. If no marker found, use just the basename
 */
export function normalizeModule(filename: string): string {
  if (!filename) return '?';

  let result = filename;

  // 1. Strip URL origin
  result = result.replace(/^https?:\/\/[^/]+/, '');

  // 2. Strip leading path segments like /static/js/, /assets/, etc.
  result = result.replace(/^\/(?:static|assets|dist|build|public|_next)\/(?:js\/|css\/)?/, '/');

  // 3. Strip content hashes (e.g. app.4f2a9b.js → app.js, main-abc12345.js → main.js)
  // May need multiple passes for chained hashes like chunk-vendors.a1b2c3d4.e5f6a7b8.js
  let prev = '';
  while (prev !== result) {
    prev = result;
    result = result.replace(CONTENT_HASH_RE, '.');
  }

  // 4. Trim to a known root marker
  for (const marker of ROOT_MARKERS) {
    const idx = result.indexOf(marker);
    if (idx !== -1) {
      return result.slice(idx);
    }
  }

  // 5. No root marker found — strip to basename
  const lastSlash = result.lastIndexOf('/');
  if (lastSlash !== -1) {
    result = result.slice(lastSlash + 1);
  }

  return result || '?';
}
