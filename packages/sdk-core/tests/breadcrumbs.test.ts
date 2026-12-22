import { describe, it, expect } from 'vitest';
import { BreadcrumbBuffer } from '../src/breadcrumbs.js';

describe('BreadcrumbBuffer', () => {
  function makeCrumb(i: number) {
    return {
      ts: new Date(Date.now() + i * 1000).toISOString(),
      category: 'test',
      message: `breadcrumb ${i}`,
    };
  }

  it('adds and retrieves breadcrumbs in order', () => {
    const buf = new BreadcrumbBuffer(5);
    buf.add(makeCrumb(1));
    buf.add(makeCrumb(2));
    buf.add(makeCrumb(3));

    const all = buf.getAll();
    expect(all).toHaveLength(3);
    expect(all[0]!.message).toBe('breadcrumb 1');
    expect(all[2]!.message).toBe('breadcrumb 3');
  });

  it('evicts oldest when full (ring buffer wrap-around)', () => {
    const buf = new BreadcrumbBuffer(3);
    buf.add(makeCrumb(1));
    buf.add(makeCrumb(2));
    buf.add(makeCrumb(3));
    buf.add(makeCrumb(4)); // evicts 1
    buf.add(makeCrumb(5)); // evicts 2

    const all = buf.getAll();
    expect(all).toHaveLength(3);
    expect(all[0]!.message).toBe('breadcrumb 3'); // oldest remaining
    expect(all[2]!.message).toBe('breadcrumb 5'); // newest
  });

  it('wraps around multiple times correctly', () => {
    const buf = new BreadcrumbBuffer(3);
    for (let i = 1; i <= 10; i++) {
      buf.add(makeCrumb(i));
    }

    const all = buf.getAll();
    expect(all).toHaveLength(3);
    expect(all[0]!.message).toBe('breadcrumb 8');
    expect(all[1]!.message).toBe('breadcrumb 9');
    expect(all[2]!.message).toBe('breadcrumb 10');
  });

  it('caps message length at 200 chars', () => {
    const buf = new BreadcrumbBuffer();
    const longMsg = 'A'.repeat(300);
    buf.add({ ts: new Date().toISOString(), category: 'test', message: longMsg });

    const all = buf.getAll();
    expect(all[0]!.message.length).toBe(200);
  });

  it('reports correct size', () => {
    const buf = new BreadcrumbBuffer(5);
    expect(buf.size).toBe(0);
    buf.add(makeCrumb(1));
    expect(buf.size).toBe(1);
    buf.add(makeCrumb(2));
    buf.add(makeCrumb(3));
    buf.add(makeCrumb(4));
    buf.add(makeCrumb(5));
    expect(buf.size).toBe(5);
    buf.add(makeCrumb(6)); // should not exceed max
    expect(buf.size).toBe(5);
  });

  it('clears all breadcrumbs', () => {
    const buf = new BreadcrumbBuffer(5);
    buf.add(makeCrumb(1));
    buf.add(makeCrumb(2));
    buf.clear();
    expect(buf.size).toBe(0);
    expect(buf.getAll()).toEqual([]);
  });

  it('returns empty array when no breadcrumbs', () => {
    const buf = new BreadcrumbBuffer();
    expect(buf.getAll()).toEqual([]);
  });

  it('defaults to 30 max breadcrumbs', () => {
    const buf = new BreadcrumbBuffer();
    for (let i = 0; i < 50; i++) {
      buf.add(makeCrumb(i));
    }
    expect(buf.size).toBe(30);
    const all = buf.getAll();
    expect(all[0]!.message).toBe('breadcrumb 20'); // oldest remaining
    expect(all[29]!.message).toBe('breadcrumb 49'); // newest
  });
});
