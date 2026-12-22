// ─── Express Error Middleware (T7.2) ───
// Captures uncaught route errors with scrubbed request context and passes through via next(err).
// NEVER ends the response or modifies status codes!

import { captureException } from './index.js';
import { scrubRequest } from './scrub.js';
import type { ScrubOptions } from './types.js';

export interface ExpressMiddleware {
  (err: any, req: any, res: any, next: (err?: any) => void): void;
}

/**
 * Express error-handling middleware.
 * Must be mounted AFTER all other routes and middleware.
 * Captures the exception with scrubbed request data and forwards to next(err).
 */
export function errorHandler(options?: ScrubOptions): ExpressMiddleware {
  return function fingerprintErrorHandler(
    err: any,
    req: any,
    _res: any,
    next: (err?: any) => void
  ): void {
    try {
      const scrubbed = scrubRequest(req, options);
      captureException(err, {
        request: scrubbed,
      });
    } catch {
      // Never allow error tracking middleware to disrupt the host application
    }

    // T7.2: ALWAYS call next(err). Never end the response.
    next(err);
  };
}
