import { describe, it, expect } from 'vitest';
import { parseStackTrace } from '../src/stacktrace.js';

describe('parseStackTrace', () => {
  // ─── V8 stacks ───

  it('parses a standard V8 stack trace', () => {
    const stack = `TypeError: Cannot read properties of undefined (reading 'id')
    at renderRow (https://app.example.com/static/js/app.4f2a9b.js:1:48211)
    at Array.map (<anonymous>)
    at render (https://app.example.com/static/js/app.4f2a9b.js:1:50123)
    at processChild (https://cdn.jsdelivr.net/npm/react-dom@18/cjs/react-dom.js:1:1234)`;

    const frames = parseStackTrace(stack);
    expect(frames).toHaveLength(4);

    // Innermost first
    expect(frames[0]!.function).toBe('renderRow');
    expect(frames[0]!.filename).toBe('https://app.example.com/static/js/app.4f2a9b.js');
    expect(frames[0]!.lineno).toBe(1);
    expect(frames[0]!.colno).toBe(48211);
    expect(frames[0]!.inApp).toBe(true);

    // Anonymous native frame
    expect(frames[1]!.function).toBe('Array.map');
    expect(frames[1]!.inApp).toBe(false);

    // Second app frame
    expect(frames[2]!.function).toBe('render');
    expect(frames[2]!.inApp).toBe(true);

    // CDN frame → vendor
    expect(frames[3]!.function).toBe('processChild');
    expect(frames[3]!.inApp).toBe(false);
  });

  it('parses anonymous V8 frames (no function name)', () => {
    const stack = `Error: boom
    at /home/user/app/src/index.js:42:10`;

    const frames = parseStackTrace(stack);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.function).toBe('?');
    expect(frames[0]!.lineno).toBe(42);
    expect(frames[0]!.inApp).toBe(true);
  });

  it('parses V8 eval frames', () => {
    const stack = `Error: eval error
    at eval (eval at handleInput (/app/src/repl.js:10:5), <anonymous>:1:1)`;

    const frames = parseStackTrace(stack);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.function).toBe('handleInput');
    expect(frames[0]!.filename).toBe('/app/src/repl.js');
  });

  it('parses V8 async frames', () => {
    const stack = `Error: async error
    at async fetchData (https://app.example.com/src/api.js:15:3)`;

    const frames = parseStackTrace(stack);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.function).toBe('fetchData');
    expect(frames[0]!.inApp).toBe(true);
  });

  it('parses V8 new constructor frames', () => {
    const stack = `Error: constructor error
    at new AppError (/app/src/errors.js:5:10)`;

    const frames = parseStackTrace(stack);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.function).toBe('AppError');
  });

  // ─── Firefox stacks ───

  it('parses Firefox stack traces', () => {
    const stack = `renderRow@https://app.example.com/static/js/app.js:48:211
render@https://app.example.com/static/js/app.js:50:123
@https://app.example.com/static/js/vendor.js:1:999`;

    const frames = parseStackTrace(stack);
    expect(frames).toHaveLength(3);

    expect(frames[0]!.function).toBe('renderRow');
    expect(frames[0]!.inApp).toBe(true);
    expect(frames[1]!.function).toBe('render');
    expect(frames[2]!.function).toBe('?'); // anonymous
  });

  // ─── Safari stacks ───

  it('parses Safari stack traces (same format as Firefox)', () => {
    const stack = `handleClick@https://app.example.com/src/handler.js:22:8
@https://app.example.com/src/main.js:100:12`;

    const frames = parseStackTrace(stack);
    expect(frames).toHaveLength(2);
    expect(frames[0]!.function).toBe('handleClick');
    expect(frames[1]!.function).toBe('?');
  });

  // ─── Node.js stacks ───

  it('parses Node.js stacks with node_modules as vendor', () => {
    const stack = `TypeError: x is not a function
    at processRequest (/app/src/routes/user.js:42:10)
    at Layer.handle [as handle_request] (/app/node_modules/express/lib/router/layer.js:95:5)
    at next (/app/node_modules/express/lib/router/route.js:144:13)`;

    const frames = parseStackTrace(stack);
    expect(frames).toHaveLength(3);
    expect(frames[0]!.inApp).toBe(true);
    expect(frames[1]!.inApp).toBe(false); // node_modules
    expect(frames[2]!.inApp).toBe(false); // node_modules
  });

  it('parses Node internal frames as vendor', () => {
    const stack = `Error: ENOENT
    at readFile (node:internal/fs/promises:123:5)
    at loadConfig (/app/src/config.js:10:3)`;

    const frames = parseStackTrace(stack);
    expect(frames).toHaveLength(2);
    expect(frames[0]!.inApp).toBe(false); // node:internal
    expect(frames[1]!.inApp).toBe(true);
  });

  // ─── Webpack paths ───

  it('handles webpack:/// paths', () => {
    const stack = `Error: fail
    at Component (webpack:///./src/components/App.tsx:15:8)`;

    const frames = parseStackTrace(stack);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.function).toBe('Component');
  });

  // ─── Edge cases ───

  it('returns empty for null/undefined/empty input', () => {
    expect(parseStackTrace('')).toEqual([]);
    expect(parseStackTrace(undefined as unknown as string)).toEqual([]);
  });

  it('handles a stack with only the error message (no frames)', () => {
    const stack = `TypeError: Cannot read properties of undefined`;
    const frames = parseStackTrace(stack);
    expect(frames).toEqual([]);
  });
});
