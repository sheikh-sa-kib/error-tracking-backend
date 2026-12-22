// ─── Node Process Handlers (T7.1) ───
// Captures uncaughtException (fatal, bounded flush, process.exit(1) if no other listeners)
// and unhandledRejection (error, no exit).

import { captureException, flush } from './index.js';
import type { NodeSdkOptions } from './types.js';

let isInstalled = false;
let uncaughtHandler: ((err: Error, origin?: string) => Promise<void>) | null = null;
let rejectionHandler: ((reason: unknown) => void) | null = null;

export function installProcessHandlers(options: NodeSdkOptions): void {
  if (isInstalled) return;
  isInstalled = true;

  uncaughtHandler = async (err: Error) => {
    try {
      captureException(err, { level: 'fatal' });
      await flush(2000);
    } catch {
      // Safe guard
    }

    // T7.1: process.exit(1) on uncaughtException when no other listener exists
    const shouldExit = options.exitOnUncaughtException !== false;
    const listeners = process.listeners('uncaughtException');
    // Note: listeners includes this uncaughtHandler itself
    const hasOtherListeners = listeners.some(
      (l) => l !== uncaughtHandler && (l as any).__fp_handler !== true
    );

    if (shouldExit && !hasOtherListeners) {
      process.exit(1);
    }
  };
  (uncaughtHandler as any).__fp_handler = true;

  rejectionHandler = (reason: unknown) => {
    try {
      const err = reason instanceof Error ? reason : new Error(String(reason));
      captureException(err, { level: 'error' });
    } catch {
      // Safe guard
    }
  };

  process.on('uncaughtException', uncaughtHandler);
  process.on('unhandledRejection', rejectionHandler);
}

export function uninstallProcessHandlersForTesting(): void {
  if (uncaughtHandler) {
    process.removeListener('uncaughtException', uncaughtHandler);
    uncaughtHandler = null;
  }
  if (rejectionHandler) {
    process.removeListener('unhandledRejection', rejectionHandler);
    rejectionHandler = null;
  }
  isInstalled = false;
}
