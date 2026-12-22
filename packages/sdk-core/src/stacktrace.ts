// ─── Stack Trace Parsing ───
// Parses V8, Firefox, and Safari stack strings into structured frames.
// The innermost frame (the one that threw) comes FIRST in the output.
//
// This parser handles:
// - V8:     "    at functionName (filename:line:col)"
// - V8:     "    at filename:line:col" (anonymous)
// - Firefox: "functionName@filename:line:col"
// - Safari:  "functionName@filename:line:col"
// - Async:   "    at async functionName (...)"
// - Eval:    "    at eval (eval at fn (file:1:1), <anonymous>:1:1)"
// - Native:  "    at Array.forEach (<anonymous>)" or "    at Array.forEach (native)"

import type { StackFrame } from './types.js';

/** CDN hosts that should be classified as vendor frames */
const CDN_HOSTS = [
  'cdn.jsdelivr.net',
  'cdnjs.cloudflare.com',
  'unpkg.com',
  'cdn.skypack.dev',
  'esm.sh',
  'ga.jspm.io',
];

/**
 * V8-style stack frame pattern:
 *   "    at functionName (filename:line:col)"
 *   "    at filename:line:col"
 *   "    at async functionName (filename:line:col)"
 *   "    at new ClassName (filename:line:col)"
 */
const V8_FRAME_RE =
  /^\s*at\s+(?:async\s+)?(?:new\s+)?(?:(.+?)\s+\((.+?):(\d+):(\d+)\)|(.+?):(\d+):(\d+))\s*$/;

/**
 * V8 eval frame pattern:
 *   "    at eval (eval at fn (file:1:1), <anonymous>:1:1)"
 */
const V8_EVAL_RE =
  /^\s*at\s+eval\s+\(eval\s+at\s+(.+?)\s+\((.+?):(\d+):(\d+)\),\s*(?:<anonymous>|.+?):(\d+):(\d+)\)\s*$/;

/**
 * V8 native/anonymous frame:
 *   "    at Array.forEach (<anonymous>)"
 *   "    at Array.forEach (native)"
 */
const V8_NATIVE_RE = /^\s*at\s+(.+?)\s+\(<anonymous>|native\)\s*$/;

/**
 * Firefox/Safari frame pattern:
 *   "functionName@filename:line:col"
 *   "@filename:line:col" (anonymous)
 */
const FIREFOX_FRAME_RE = /^(.*)@(.+?):(\d+):(\d+)\s*$/;

/**
 * Determine if a frame is from vendor code (node_modules, CDN, native, or Node internals).
 */
function isVendorFrame(filename: string): boolean {
  if (!filename) return true;
  if (filename === '<anonymous>' || filename === 'native') return true;
  if (filename.startsWith('node:')) return true;
  if (filename.includes('node_modules')) return true;
  if (filename.includes('/internal/')) return true;

  // Check CDN hosts
  for (const host of CDN_HOSTS) {
    if (filename.includes(host)) return true;
  }

  return false;
}

/**
 * Parse a raw stack trace string into structured frames.
 * Returns frames with the innermost frame (the throw site) FIRST.
 */
export function parseStackTrace(stack: string): StackFrame[] {
  if (!stack) return [];

  const lines = stack.split('\n');
  const frames: StackFrame[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Skip the error message line (first line of a V8 stack)
    if (
      !trimmed.startsWith('at ') &&
      !trimmed.includes('@') &&
      !FIREFOX_FRAME_RE.test(trimmed)
    ) {
      continue;
    }

    const frame = parseSingleFrame(trimmed);
    if (frame) {
      frames.push(frame);
    }
  }

  // V8 stacks have the innermost frame at the top (which is what we want).
  // Firefox/Safari also have innermost at top. So no reversal needed.
  return frames;
}

function parseSingleFrame(line: string): StackFrame | null {
  // Try V8 eval first (most specific)
  let match = V8_EVAL_RE.exec(line);
  if (match) {
    const fn = match[1] ?? '?';
    const filename = match[2] ?? '<anonymous>';
    return {
      filename,
      function: fn,
      lineno: parseInt(match[3] ?? '0', 10),
      colno: parseInt(match[4] ?? '0', 10),
      inApp: !isVendorFrame(filename),
    };
  }

  // Try V8 native/anonymous
  match = V8_NATIVE_RE.exec(line);
  if (match) {
    return {
      filename: '<anonymous>',
      function: match[1] ?? '?',
      lineno: null,
      colno: null,
      inApp: false,
    };
  }

  // Try V8 standard
  match = V8_FRAME_RE.exec(line);
  if (match) {
    // Named function: groups 1-4; Anonymous: groups 5-7
    if (match[1] !== undefined) {
      const filename = match[2] ?? '<anonymous>';
      return {
        filename,
        function: match[1],
        lineno: parseInt(match[3] ?? '0', 10),
        colno: parseInt(match[4] ?? '0', 10),
        inApp: !isVendorFrame(filename),
      };
    } else {
      const filename = match[5] ?? '<anonymous>';
      return {
        filename,
        function: '?',
        lineno: parseInt(match[6] ?? '0', 10),
        colno: parseInt(match[7] ?? '0', 10),
        inApp: !isVendorFrame(filename),
      };
    }
  }

  // Try Firefox/Safari
  match = FIREFOX_FRAME_RE.exec(line);
  if (match) {
    const fn = match[1] || '?';
    const filename = match[2] ?? '<anonymous>';
    return {
      filename,
      function: fn,
      lineno: parseInt(match[3] ?? '0', 10),
      colno: parseInt(match[4] ?? '0', 10),
      inApp: !isVendorFrame(filename),
    };
  }

  return null;
}

export { isVendorFrame };
