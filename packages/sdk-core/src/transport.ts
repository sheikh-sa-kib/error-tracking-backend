// ─── Transport Interface ───
// Defines the transport interface for sending envelopes to the ingest endpoint.
// Concrete implementations live in sdk-browser and sdk-node.

import type { Envelope } from './types.js';

/** Result of a transport send attempt */
export interface TransportResult {
  status: number;
  retryAfter?: number;
  accepted?: number;
  dropped?: number;
  sampled?: boolean;
}

/** Transport options */
export interface TransportOptions {
  /** The full ingest URL (e.g. http://localhost:4200/ingest/PROJECT_KEY) */
  url: string;
  /** Request timeout in ms */
  timeout?: number;
}

/** Transport interface — implemented per platform */
export interface Transport {
  send(envelope: Envelope): Promise<TransportResult>;
  flush(timeoutMs?: number): Promise<void>;
}

/**
 * Parse a DSN string into its parts.
 * DSN format: http(s)://host:port/ingest/KEY
 */
export function parseDsn(
  dsn: string
): { url: string; key: string } | null {
  try {
    const url = new URL(dsn);
    const parts = url.pathname.split('/');
    const key = parts[parts.length - 1];
    if (!key) return null;

    // The ingest URL is everything up to and including the key
    return { url: dsn, key };
  } catch {
    return null;
  }
}
