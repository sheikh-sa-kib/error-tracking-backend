// ─── Grouping Rules Loader with ReDoS Safety ───
// Caches project rules for 60 seconds.
// Protects against catastrophic backtracking (ReDoS) via:
// 1. Length cap (regex ≤ 250 chars, input ≤ 500 chars)
// 2. Pre-compilation and validation
// 3. Execution in isolated VM context with a strict 50ms timeout

import vm from 'node:vm';
import type { Pool } from 'pg';
import type { GroupingRule } from '@fingerprint/core';

interface DbGroupingRule {
  id: string;
  project_id: string;
  priority: number;
  match_type: 'exception_type' | 'message_regex' | 'path_glob';
  match_value: string;
  fingerprint: string[];
  enabled: boolean;
}

interface CacheEntry {
  rules: GroupingRule[];
  expiresAt: number;
}

const rulesCache = new Map<string, CacheEntry>();
const compiledRegexes = new Map<string, RegExp>();

const MAX_REGEX_LENGTH = 250;
const MAX_INPUT_LENGTH = 500;
const REGEX_TIMEOUT_MS = 50;

/**
 * Executes a regex safely with a hard timeout to prevent ReDoS CPU hangs.
 */
export function safeRegexMatch(pattern: string, input: string): boolean {
  if (pattern.length > MAX_REGEX_LENGTH) {
    console.warn(`[GroupingRules] Regex pattern exceeded length cap (${pattern.length} > ${MAX_REGEX_LENGTH})`);
    return false;
  }

  const cappedInput = input.slice(0, MAX_INPUT_LENGTH);

  let regex = compiledRegexes.get(pattern);
  if (!regex) {
    try {
      regex = new RegExp(pattern, 'i');
      compiledRegexes.set(pattern, regex);
    } catch (err) {
      console.warn(`[GroupingRules] Invalid regex pattern "${pattern}":`, err);
      return false;
    }
  }

  try {
    // Run regex test inside VM sandbox with timeout
    const script = new vm.Script('re.test(text)');
    const context = vm.createContext({ re: regex, text: cappedInput });
    return script.runInContext(context, { timeout: REGEX_TIMEOUT_MS }) as boolean;
  } catch (err: any) {
    // Timeout or VM execution error
    console.warn(`[GroupingRules] Regex execution timed out (ReDoS averted) for pattern "${pattern}":`, err?.message);
    return false;
  }
}

/**
 * Loads grouping rules for a project with a 60-second in-memory cache.
 */
export async function loadGroupingRules(
  projectId: string,
  pool: Pool
): Promise<GroupingRule[]> {
  const now = Date.now();
  const cached = rulesCache.get(projectId);
  if (cached && cached.expiresAt > now) {
    return cached.rules;
  }

  const { rows } = await pool.query<DbGroupingRule>(
    `
    select id, project_id, priority, match_type, match_value, fingerprint
    from grouping_rules
    where project_id = $1 and enabled = true
    order by priority asc;
    `,
    [projectId]
  );

  const rules: GroupingRule[] = rows.map((r) => ({
    id: r.id,
    priority: r.priority,
    matchType: r.match_type,
    matchValue: r.match_value,
    fingerprint: r.fingerprint,
    // Provide custom matcher using safeRegexMatch for message_regex
    customMatcher: (type: string, value: string, path: string) => {
      if (r.match_type === 'exception_type') {
        return type.toLowerCase() === r.match_value.toLowerCase();
      }
      if (r.match_type === 'message_regex') {
        return safeRegexMatch(r.match_value, value);
      }
      if (r.match_type === 'path_glob') {
        return path.includes(r.match_value);
      }
      return false;
    },
  }));

  rulesCache.set(projectId, {
    rules,
    expiresAt: now + 60_000,
  });

  return rules;
}

export function clearRulesCache(): void {
  rulesCache.clear();
  compiledRegexes.clear();
}
