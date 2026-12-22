// ─── SDK Core — Public API ───
// Re-exports all modules for consumption by sdk-browser and sdk-node.
// This package has ZERO runtime dependencies.

export type {
  Level,
  StackFrame,
  ExceptionData,
  Breadcrumb,
  UserContext,
  RequestContext,
  ErrorEvent,
  Envelope,
  Fingerprint,
  GroupingInputs,
  GroupingRule,
  NormalizedEvent,
} from './types.js';

export { parseStackTrace, isVendorFrame } from './stacktrace.js';
export { normalizeMessage } from './normalize.js';
export { normalizeModule } from './module.js';
export { computeFingerprint, fnv1aHash } from './fingerprint.js';
export { BreadcrumbBuffer } from './breadcrumbs.js';
export {
  createEnvelope,
  isValidEnvelope,
  MAX_EVENTS_PER_ENVELOPE,
} from './envelope.js';
export { parseDsn } from './transport.js';
export type { Transport, TransportResult, TransportOptions } from './transport.js';
