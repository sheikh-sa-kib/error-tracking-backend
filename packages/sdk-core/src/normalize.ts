// ─── Message Normalisation ───
// Replaces variable parts of error messages with placeholders so that
// "User 4821 not found" and "User 9107 not found" produce the same fingerprint.
//
// ORDER MATTERS: URLs must be replaced before paths, paths before numbers,
// because a URL contains paths and numbers. Processing in the wrong order
// would mangle URLs into something like "<path>/<num>".
//
// Each rule has a unit test with at least the example shown.

/**
 * Replace variable parts of an error message with deterministic placeholders.
 * The result is capped at 200 characters.
 */
export function normalizeMessage(msg: string | null | undefined): string {
  if (!msg) return '';

  let result = msg;

  // 1. URLs (keep host+port, drop path/query/fragment)
  // Must come first: URLs contain paths and numbers
  result = result.replace(
    /https?:\/\/([^\s/]+)[^\s]*/g,
    (_match, host: string) => `<url:${host}>`
  );

  // 2. File paths (Unix and Windows)
  // After URLs so we don't mangle URL paths
  result = result.replace(
    /(?:\/[\w.-]+){2,}(?:\/[\w.-]*)?/g,
    '<path>'
  );

  // 3. Emails (before numbers, so the digits in emails don't get replaced)
  result = result.replace(
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
    '<email>'
  );

  // 4. UUIDs (before hex, since UUIDs contain hex)
  result = result.replace(
    /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g,
    '<uuid>'
  );

  // 5. Long hex strings / hashes (≥8 hex chars that aren't just repeated chars)
  // Must contain at least 2 distinct characters to avoid matching 'AAAAAAAA'
  result = result.replace(
    /\b[0-9a-fA-F]{8,}\b/g,
    (match) => {
      const unique = new Set(match.toLowerCase());
      return unique.size >= 2 ? '<hex>' : match;
    }
  );

  // 6. IP addresses (before numbers)
  result = result.replace(
    /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g,
    '<ip>'
  );

  // 7. Integers and decimals
  // After URLs, paths, emails, UUIDs, hex, IPs — all of which contain digits
  // Use (?<![a-zA-Z]) to avoid matching digits inside words, but allow "30000ms" → "<num>ms"
  result = result.replace(
    /(?<![a-zA-Z])\d+(?:\.\d+)?/g,
    '<num>'
  );

  // 8. Quoted strings (single or double)
  result = result.replace(
    /'[^']*'/g,
    '<str>'
  );
  result = result.replace(
    /"[^"]*"/g,
    '<str>'
  );

  // 9. Trailing whitespace and repeated spaces
  result = result.replace(/\s+/g, ' ').trim();

  // Cap at 200 chars
  if (result.length > 200) {
    result = result.slice(0, 200);
  }

  return result;
}
