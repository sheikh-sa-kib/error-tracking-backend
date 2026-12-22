// ─── Fingerprint Computation ───
// THE HEART OF THE PRODUCT.
//
// A fingerprint is a stable hash that identifies "the same bug".
// It is computed on the SERVER (in the worker), not in the SDK.
//
// CRITICAL: Line numbers and column numbers are NEVER included.
// Adding a single console.log at the top of a file shifts every line below it.
// If line numbers were in the fingerprint, that one-character commit would split
// one issue into two and reset its history. Module + function name is stable
// across edits, and is what a human means by "the same bug".
//
// The fingerprint returns both the hash AND the inputs that produced it,
// so the dashboard can show "why this grouped here" (the grouping explainer).

import type {
  Fingerprint,
  GroupingRule,
  NormalizedEvent,
} from './types.js';
import { normalizeMessage } from './normalize.js';
import { normalizeModule } from './module.js';

/**
 * Simple hash function: FNV-1a 32-bit, output as 8-char hex.
 * Deterministic, fast, and sufficient for grouping (not cryptographic).
 * We hash the parts array joined by newlines.
 */
function fnv1aHash(parts: string[]): string {
  const str = parts.join('\n');
  let hash = 0x811c9dc5; // FNV offset basis
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    // Multiply by FNV prime (0x01000193), keeping it 32-bit
    hash = (hash * 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Check if a grouping rule matches an event.
 */
function matchesRule(rule: GroupingRule, ev: NormalizedEvent): boolean {
  switch (rule.matchType) {
    case 'exception_type':
      return ev.exception?.type === rule.matchValue;

    case 'message_regex': {
      const msg = ev.exception?.value ?? ev.message ?? '';
      try {
        // Length cap for ReDoS safety
        if (rule.matchValue.length > 200) return false;
        const re = new RegExp(rule.matchValue, 'i');
        return re.test(msg);
      } catch {
        return false;
      }
    }

    case 'path_glob': {
      const frames = ev.exception?.frames ?? [];
      const pattern = rule.matchValue.toLowerCase();
      return frames.some(
        (f) => f.filename.toLowerCase().includes(pattern)
      );
    }

    default:
      return false;
  }
}

/**
 * Compute a fingerprint for an event.
 *
 * Priority:
 * 0. Explicit override from a project grouping rule
 * 1. Explicit override from the SDK (fingerprintOverride)
 * 2. Exception-based: type + top N in-app frames (module:function, NO line numbers)
 * 3. Exception without in-app frames: type + normalised message
 * 4. Message-based: level + normalised message
 *
 * Returns both the hash and the inputs for the grouping explainer.
 */
export function computeFingerprint(
  ev: NormalizedEvent,
  rules: GroupingRule[] = []
): Fingerprint {
  // 0. Check project grouping rules (sorted by priority)
  const sortedRules = [...rules].sort((a, b) => a.priority - b.priority);
  for (const rule of sortedRules) {
    if (matchesRule(rule, ev)) {
      const hash = fnv1aHash(['rule', rule.id, ...rule.fingerprint]);
      return {
        hash,
        inputs: {
          strategy: 'rule',
          ruleId: rule.id,
          customKeys: rule.fingerprint,
        },
      };
    }
  }

  // 1. SDK-provided override
  if (ev.fingerprintOverride && ev.fingerprintOverride.length > 0) {
    const hash = fnv1aHash(['custom', ...ev.fingerprintOverride]);
    return {
      hash,
      inputs: {
        strategy: 'custom',
        customKeys: ev.fingerprintOverride,
      },
    };
  }

  // 2. Exception-based grouping
  if (ev.exception) {
    const inAppFrames = ev.exception.frames
      .filter((f) => f.inApp)
      .slice(0, 5) // innermost 5 in-app frames (frames are already innermost-first)
      .map(
        (f) => `${normalizeModule(f.filename)}:${f.function ?? '?'}`
        // NOTE: no line numbers, no columns — this is the key design decision
      );

    if (inAppFrames.length > 0) {
      const hash = fnv1aHash(['exc', ev.exception.type, ...inAppFrames]);
      return {
        hash,
        inputs: {
          strategy: 'exc',
          type: ev.exception.type,
          frames: inAppFrames,
          normalizedMessage: normalizeMessage(ev.exception.value),
        },
      };
    }

    // No in-app frames (e.g. CDN-only trace): fall back to type + normalised message
    const normalized = normalizeMessage(ev.exception.value);
    const hash = fnv1aHash(['exc-msg', ev.exception.type, normalized]);
    return {
      hash,
      inputs: {
        strategy: 'exc-msg',
        type: ev.exception.type,
        normalizedMessage: normalized,
      },
    };
  }

  // 3. Message-based grouping
  const normalized = normalizeMessage(ev.message);
  const hash = fnv1aHash(['msg', ev.level, normalized]);
  return {
    hash,
    inputs: {
      strategy: 'msg',
      normalizedMessage: normalized,
    },
  };
}

export { fnv1aHash };
