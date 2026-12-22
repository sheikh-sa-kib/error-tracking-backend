// ─── Node SDK Types ───

import type {
  ErrorEvent,
  Level,
  Breadcrumb,
  UserContext,
  RequestContext,
} from '@fingerprint/core';

export type { ErrorEvent, Level, Breadcrumb, UserContext, RequestContext };

export interface ScrubOptions {
  allowCookies?: boolean;
  allowAuthHeaders?: boolean;
  allowBody?: boolean;
}

export interface NodeSdkOptions extends ScrubOptions {
  dsn: string;
  release?: string;
  environment?: string;
  beforeSend?: (event: ErrorEvent) => ErrorEvent | null;
  debug?: boolean;
  maxBreadcrumbs?: number;
  flushIntervalMs?: number;
  batchSize?: number;
  exitOnUncaughtException?: boolean;
}
