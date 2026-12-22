// ─── Request Scrubbing (T7.3) ───
// Default zero-PII: NO cookies, NO bodies, NO authorization headers,
// and scrubbing of sensitive query parameters (password, token, secret).

import type { RequestContext } from '@fingerprint/core';
import type { ScrubOptions } from './types.js';

const SENSITIVE_QUERY_REGEX = /([?&](?:password|passwd|secret|token|api_?key|auth|access_?token)=)[^&]*/gi;

export function scrubRequest(req: any, options?: ScrubOptions): RequestContext {
  if (!req || typeof req !== 'object') {
    return { url: '/', method: 'GET' };
  }

  const rawUrl: string = req.originalUrl || req.url || '/';
  const scrubbedUrl = rawUrl.replace(SENSITIVE_QUERY_REGEX, '$1[SCRUBBED]');
  const method: string = (req.method || 'GET').toUpperCase();

  const scrubbedHeaders: Record<string, string> = {};
  if (req.headers && typeof req.headers === 'object') {
    for (const [key, value] of Object.entries(req.headers)) {
      const lowerKey = key.toLowerCase();

      // 1. Cookies
      if (!options?.allowCookies && (lowerKey === 'cookie' || lowerKey === 'set-cookie')) {
        continue;
      }

      // 2. Authorization and sensitive headers
      if (!options?.allowAuthHeaders) {
        if (
          lowerKey === 'authorization' ||
          lowerKey === 'proxy-authorization' ||
          lowerKey === 'x-api-key' ||
          lowerKey === 'api-key' ||
          lowerKey.includes('token') ||
          lowerKey.includes('secret') ||
          lowerKey.includes('auth') ||
          lowerKey.includes('password')
        ) {
          continue;
        }
      }

      if (typeof value === 'string') {
        scrubbedHeaders[lowerKey] = value;
      } else if (Array.isArray(value)) {
        scrubbedHeaders[lowerKey] = value.join(', ');
      }
    }
  }

  const result: RequestContext = {
    url: scrubbedUrl,
    method,
    headers: scrubbedHeaders,
  };

  return result;
}
