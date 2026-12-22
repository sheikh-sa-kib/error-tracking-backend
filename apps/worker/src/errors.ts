// ─── Worker Error Classification ───
// BullMQ's UnrecoverableError causes a job to fail immediately without burning retries.
// Retryable errors (network blips, lock timeouts) burn up to 5 attempts with exponential backoff.

export { UnrecoverableError } from 'bullmq';
