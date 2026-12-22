// ─── Envelope ───
// The wire format: SDK metadata + 1..20 events.
// This module handles construction and validation of envelopes.

import type { Envelope, ErrorEvent } from './types.js';

const MAX_EVENTS_PER_ENVELOPE = 20;

/**
 * Create an envelope from a list of events and SDK metadata.
 */
export function createEnvelope(
  events: ErrorEvent[],
  sdkName: string,
  sdkVersion: string
): Envelope {
  if (events.length === 0) {
    throw new Error('Envelope must contain at least one event');
  }
  if (events.length > MAX_EVENTS_PER_ENVELOPE) {
    throw new Error(
      `Envelope may contain at most ${MAX_EVENTS_PER_ENVELOPE} events, got ${events.length}`
    );
  }

  return {
    sdk: { name: sdkName, version: sdkVersion },
    sentAt: new Date().toISOString(),
    events,
  };
}

/**
 * Basic envelope shape validation (used client-side before sending).
 * Full validation happens server-side with JSON Schema.
 */
export function isValidEnvelope(data: unknown): data is Envelope {
  if (!data || typeof data !== 'object') return false;
  const obj = data as Record<string, unknown>;

  if (!obj['sdk'] || typeof obj['sdk'] !== 'object') return false;
  const sdk = obj['sdk'] as Record<string, unknown>;
  if (typeof sdk['name'] !== 'string' || typeof sdk['version'] !== 'string') return false;

  if (typeof obj['sentAt'] !== 'string') return false;

  if (!Array.isArray(obj['events'])) return false;
  if (obj['events'].length === 0 || obj['events'].length > MAX_EVENTS_PER_ENVELOPE) return false;

  return true;
}

export { MAX_EVENTS_PER_ENVELOPE };
