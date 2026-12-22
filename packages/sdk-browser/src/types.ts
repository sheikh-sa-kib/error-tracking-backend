// ─── Browser SDK Types ───

import type { StackFrame, Breadcrumb } from '@fingerprint/core';

export interface DsnParsed {
  endpoint: string;
  key: string;
}

export interface UserContext {
  id?: string;
  email?: string;
  username?: string;
  [key: string]: any;
}

export interface BrowserEvent {
  eventId: string;
  timestamp: string;
  level: 'fatal' | 'error' | 'warning' | 'info' | 'debug';
  release?: string | null;
  environment?: string | null;
  exception?: {
    type: string;
    value: string;
    frames: StackFrame[];
  } | null;
  message?: string | null;
  user?: UserContext | null;
  tags?: Record<string, string>;
  contexts?: Record<string, any>;
  breadcrumbs?: Breadcrumb[];
  fingerprintOverride?: string[] | null;
  repeat_count?: number;
}

export interface BrowserSdkOptions {
  dsn: string;
  release?: string;
  environment?: string;
  beforeSend?: (event: BrowserEvent) => BrowserEvent | null;
  captureConsoleErrors?: boolean;
  debug?: boolean;
  maxBreadcrumbs?: number;
  flushIntervalMs?: number;
  batchSize?: number;
}
