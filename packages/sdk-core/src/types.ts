// ─── Core Types for Fingerprint SDK ───
// Zero dependencies. These types define the wire format and internal structures.

/** Error severity levels, ordered by severity */
export type Level = 'debug' | 'info' | 'warning' | 'error' | 'fatal';

/** A single stack frame, parsed from a native stack string */
export interface StackFrame {
  filename: string;
  function: string;
  lineno: number | null;
  colno: number | null;
  /** true if the frame is from the app's code, false if from a vendor/library */
  inApp: boolean;
}

/** An exception with its type, message, and parsed frames */
export interface ExceptionData {
  type: string;
  value: string;
  /** Frames ordered innermost-first (i.e., the function that threw is at index 0) */
  frames: StackFrame[];
}

/** A breadcrumb: a small log of what happened before the error */
export interface Breadcrumb {
  ts: string;
  category: string;
  message: string;
  level?: Level;
  data?: Record<string, unknown>;
}

/** User context, optional */
export interface UserContext {
  id?: string;
  email?: string;
  username?: string;
  ip?: string;
}

/** HTTP request context */
export interface RequestContext {
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
}

/** A single error event as captured by the SDK */
export interface ErrorEvent {
  eventId: string;
  timestamp: string;
  level: Level;
  release?: string;
  environment?: string;
  exception?: ExceptionData;
  message?: string;
  user?: UserContext;
  tags?: Record<string, string>;
  contexts?: Record<string, Record<string, unknown>>;
  breadcrumbs?: Breadcrumb[];
  request?: RequestContext;
  fingerprintOverride?: string[] | null;
  repeatCount?: number;
}

/** The envelope sent over the wire: SDK metadata + 1..20 events */
export interface Envelope {
  sdk: { name: string; version: string };
  sentAt: string;
  events: ErrorEvent[];
}

/** The result of fingerprinting: the hash and the inputs that produced it */
export interface Fingerprint {
  hash: string;
  inputs: GroupingInputs;
}

/** The explainer: what went into the fingerprint */
export interface GroupingInputs {
  strategy: 'exc' | 'exc-msg' | 'msg' | 'rule' | 'custom';
  type?: string;
  frames?: string[];
  normalizedMessage?: string;
  ruleId?: string;
  customKeys?: string[];
}

/** A project-level grouping rule override */
export interface GroupingRule {
  id: string;
  matchType: 'exception_type' | 'message_regex' | 'path_glob';
  matchValue: string;
  fingerprint: string[];
  priority: number;
}

/** A normalized event ready for fingerprinting */
export interface NormalizedEvent {
  exception?: {
    type: string;
    value: string;
    frames: StackFrame[];
  };
  message?: string;
  level: Level;
  fingerprintOverride?: string[] | null;
}
