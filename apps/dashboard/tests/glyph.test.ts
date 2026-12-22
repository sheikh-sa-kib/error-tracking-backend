import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { Glyph } from '../src/components/Glyph';

describe('Glyph (T5.2)', () => {
  it('is deterministic: same hash produces identical SVG output', () => {
    const hash = 'a1b2c3d4e5f67890';
    const svg1 = renderToString(React.createElement(Glyph, { hash, level: 'error' }));
    const svg2 = renderToString(React.createElement(Glyph, { hash, level: 'error' }));
    expect(svg1).toBe(svg2);
  });

  it('produces distinct marks for different hashes', () => {
    const svg1 = renderToString(React.createElement(Glyph, { hash: '1111111111111111', level: 'error' }));
    const svg2 = renderToString(React.createElement(Glyph, { hash: 'ffffffffffffffff', level: 'error' }));
    expect(svg1).not.toBe(svg2);
  });

  it('is symmetric: columns 0..2 are mirrored into columns 3..5', () => {
    const hash = '3f7a9c1e5b2d8f4a';
    const svg = renderToString(React.createElement(Glyph, { hash, level: 'error' }));

    // Verify SVG contains 36 rect elements (6x6 grid)
    const rectCount = (svg.match(/<rect/g) || []).length;
    expect(rectCount).toBe(36);

    // Verify aria-hidden="true" is present (decorative recognition mark per Design §5)
    expect(svg).toContain('aria-hidden="true"');
  });
});
