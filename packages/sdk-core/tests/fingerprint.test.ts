import { describe, it, expect } from 'vitest';
import { computeFingerprint } from '../src/fingerprint.js';
import type { NormalizedEvent, GroupingRule } from '../src/types.js';

/**
 * ─── F1: Fingerprint Stability Test Suite ───
 *
 * THE defining test of the project.
 * Same bug, different irrelevant details → SAME fingerprint.
 * Different bugs → DIFFERENT fingerprint.
 */
describe('computeFingerprint — F1 stability', () => {
  // ─── Helper: create a base event ───
  function makeEvent(overrides: Partial<NormalizedEvent> = {}): NormalizedEvent {
    return {
      level: 'error',
      exception: {
        type: 'TypeError',
        value: "Cannot read properties of undefined (reading 'id')",
        frames: [
          {
            filename: 'https://app.com/static/js/app.4f2a9b.js',
            function: 'renderRow',
            lineno: 48,
            colno: 211,
            inApp: true,
          },
          {
            filename: 'https://app.com/static/js/app.4f2a9b.js',
            function: 'render',
            lineno: 50,
            colno: 123,
            inApp: true,
          },
          {
            filename: 'https://cdn.jsdelivr.net/npm/react@18/index.js',
            function: 'processChild',
            lineno: 1234,
            colno: 56,
            inApp: false,
          },
        ],
      },
      ...overrides,
    };
  }

  it('same error, different line numbers → same fingerprint', () => {
    const ev1 = makeEvent();
    const ev2 = makeEvent({
      exception: {
        type: 'TypeError',
        value: "Cannot read properties of undefined (reading 'id')",
        frames: [
          {
            filename: 'https://app.com/static/js/app.4f2a9b.js',
            function: 'renderRow',
            lineno: 55, // different line!
            colno: 300, // different col!
            inApp: true,
          },
          {
            filename: 'https://app.com/static/js/app.4f2a9b.js',
            function: 'render',
            lineno: 57, // different line!
            colno: 200,
            inApp: true,
          },
          {
            filename: 'https://cdn.jsdelivr.net/npm/react@18/index.js',
            function: 'processChild',
            lineno: 1234,
            colno: 56,
            inApp: false,
          },
        ],
      },
    });

    expect(computeFingerprint(ev1).hash).toBe(computeFingerprint(ev2).hash);
  });

  it('same error, different user id in the message → same fingerprint', () => {
    const ev1 = makeEvent({
      exception: {
        type: 'NotFoundError',
        value: 'User 4821 not found',
        frames: [],
      },
    });
    const ev2 = makeEvent({
      exception: {
        type: 'NotFoundError',
        value: 'User 9107 not found',
        frames: [],
      },
    });

    // Both fall back to exc-msg (no in-app frames), and the normalised message
    // replaces the user id: "User <num> not found"
    expect(computeFingerprint(ev1).hash).toBe(computeFingerprint(ev2).hash);
  });

  it('same error, different deploy directory → same fingerprint', () => {
    const ev1 = makeEvent({
      exception: {
        type: 'TypeError',
        value: "Cannot read properties of undefined (reading 'id')",
        frames: [
          {
            filename: '/var/www/releases/2026-09-13/src/routes/user.js',
            function: 'getUser',
            lineno: 42,
            colno: 10,
            inApp: true,
          },
        ],
      },
    });
    const ev2 = makeEvent({
      exception: {
        type: 'TypeError',
        value: "Cannot read properties of undefined (reading 'id')",
        frames: [
          {
            filename: '/var/www/releases/2026-09-14/src/routes/user.js',
            function: 'getUser',
            lineno: 42,
            colno: 10,
            inApp: true,
          },
        ],
      },
    });

    // normalizeModule strips the deploy directory:
    // both become "src/routes/user.js:getUser"
    expect(computeFingerprint(ev1).hash).toBe(computeFingerprint(ev2).hash);
  });

  it('same error, different vendor frames → same fingerprint', () => {
    const ev1 = makeEvent();
    const ev2 = makeEvent({
      exception: {
        type: 'TypeError',
        value: "Cannot read properties of undefined (reading 'id')",
        frames: [
          {
            filename: 'https://app.com/static/js/app.4f2a9b.js',
            function: 'renderRow',
            lineno: 48,
            colno: 211,
            inApp: true,
          },
          {
            filename: 'https://app.com/static/js/app.4f2a9b.js',
            function: 'render',
            lineno: 50,
            colno: 123,
            inApp: true,
          },
          // Completely different vendor frames
          {
            filename: 'https://unpkg.com/some-lib@2.0/index.js',
            function: 'internalStuff',
            lineno: 999,
            colno: 1,
            inApp: false,
          },
          {
            filename: 'node_modules/other-lib/dist/index.js',
            function: 'otherFn',
            lineno: 50,
            colno: 20,
            inApp: false,
          },
        ],
      },
    });

    // Vendor frames are excluded from fingerprinting
    expect(computeFingerprint(ev1).hash).toBe(computeFingerprint(ev2).hash);
  });

  it('different error type, same message → DIFFERENT fingerprint', () => {
    const ev1 = makeEvent({
      exception: {
        type: 'TypeError',
        value: 'something broke',
        frames: [],
      },
    });
    const ev2 = makeEvent({
      exception: {
        type: 'ReferenceError',
        value: 'something broke',
        frames: [],
      },
    });

    expect(computeFingerprint(ev1).hash).not.toBe(computeFingerprint(ev2).hash);
  });

  it('same type, genuinely different in-app frames → DIFFERENT fingerprint', () => {
    const ev1 = makeEvent({
      exception: {
        type: 'TypeError',
        value: 'x is not a function',
        frames: [
          {
            filename: '/app/src/moduleA.js',
            function: 'functionA',
            lineno: 10,
            colno: 5,
            inApp: true,
          },
        ],
      },
    });
    const ev2 = makeEvent({
      exception: {
        type: 'TypeError',
        value: 'x is not a function',
        frames: [
          {
            filename: '/app/src/moduleB.js',
            function: 'functionB',
            lineno: 20,
            colno: 15,
            inApp: true,
          },
        ],
      },
    });

    expect(computeFingerprint(ev1).hash).not.toBe(computeFingerprint(ev2).hash);
  });

  it('1,000 events from 3 distinct bugs → exactly 3 fingerprints', () => {
    const bugs: NormalizedEvent[] = [
      makeEvent({
        exception: {
          type: 'TypeError',
          value: "Cannot read 'id'",
          frames: [
            { filename: '/app/src/a.js', function: 'fnA', lineno: 1, colno: 1, inApp: true },
          ],
        },
      }),
      makeEvent({
        exception: {
          type: 'ReferenceError',
          value: 'x is not defined',
          frames: [
            { filename: '/app/src/b.js', function: 'fnB', lineno: 1, colno: 1, inApp: true },
          ],
        },
      }),
      makeEvent({
        exception: {
          type: 'SyntaxError',
          value: 'Unexpected token',
          frames: [
            { filename: '/app/src/c.js', function: 'fnC', lineno: 1, colno: 1, inApp: true },
          ],
        },
      }),
    ];

    const fingerprints = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const bug = bugs[i % 3]!;
      // Vary the line number each time to prove it doesn't affect the fingerprint
      const varied: NormalizedEvent = {
        ...bug,
        exception: {
          ...bug.exception!,
          frames: bug.exception!.frames.map((f) => ({
            ...f,
            lineno: (f.lineno ?? 0) + i,
          })),
        },
      };
      fingerprints.add(computeFingerprint(varied).hash);
    }

    expect(fingerprints.size).toBe(3);
  });
});

describe('computeFingerprint — grouping rules', () => {
  it('uses a matching rule over default grouping', () => {
    const ev: NormalizedEvent = {
      level: 'error',
      exception: {
        type: 'TimeoutError',
        value: 'Request timed out after 30000ms',
        frames: [
          { filename: '/app/src/api.js', function: 'fetch', lineno: 10, colno: 1, inApp: true },
        ],
      },
    };

    const rules: GroupingRule[] = [
      {
        id: 'rule-1',
        matchType: 'exception_type',
        matchValue: 'TimeoutError',
        fingerprint: ['timeout'],
        priority: 100,
      },
    ];

    const result = computeFingerprint(ev, rules);
    expect(result.inputs.strategy).toBe('rule');
    expect(result.inputs.ruleId).toBe('rule-1');
  });

  it('uses SDK override when no rule matches', () => {
    const ev: NormalizedEvent = {
      level: 'error',
      exception: {
        type: 'CustomError',
        value: 'custom',
        frames: [],
      },
      fingerprintOverride: ['my-custom-group'],
    };

    const result = computeFingerprint(ev);
    expect(result.inputs.strategy).toBe('custom');
  });

  it('falls back to message-based grouping for captureMessage', () => {
    const ev: NormalizedEvent = {
      level: 'warning',
      message: 'Something unusual happened at position 42',
    };

    const result = computeFingerprint(ev);
    expect(result.inputs.strategy).toBe('msg');
    expect(result.inputs.normalizedMessage).toBe('Something unusual happened at position <num>');
  });
});

describe('computeFingerprint — grouping explainer', () => {
  it('includes frames in the explainer for exception-based grouping', () => {
    const ev: NormalizedEvent = {
      level: 'error',
      exception: {
        type: 'TypeError',
        value: 'x is undefined',
        frames: [
          { filename: '/app/src/rows.js', function: 'renderRow', lineno: 48, colno: 1, inApp: true },
          { filename: '/app/src/table.js', function: 'render', lineno: 112, colno: 1, inApp: true },
        ],
      },
    };

    const result = computeFingerprint(ev);
    expect(result.inputs.strategy).toBe('exc');
    expect(result.inputs.type).toBe('TypeError');
    expect(result.inputs.frames).toBeDefined();
    expect(result.inputs.frames!.length).toBe(2);
    expect(result.inputs.frames![0]).toContain('renderRow');
    expect(result.inputs.frames![1]).toContain('render');
  });
});
