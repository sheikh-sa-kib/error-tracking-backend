// ─── Fingerprint Glyph Component (T5.2) ───
// Deterministic 6×6 symmetric mark derived from the fingerprint hash.
// Columns 0–2 are mirrored into 3–5 for memorable identicon-style recognition.
// Pure SVG, memoised, aria-hidden="true".

import React, { memo } from 'react';

interface GlyphProps {
  hash: string;
  level?: 'debug' | 'info' | 'warning' | 'error' | 'fatal';
  size?: number;
  className?: string;
}

const LEVEL_COLORS: Record<string, string> = {
  debug: '#6E7F8D',
  info: '#4EA3C7',
  warning: '#D9A23A',
  error: '#E2604A',
  fatal: '#C93A78',
};

function generateGrid(hash: string): boolean[][] {
  const grid: boolean[][] = Array.from({ length: 6 }, () => Array(6).fill(false));
  const cleanHash = (hash || '00000000').replace(/[^0-9a-f]/gi, '');

  let bitIndex = 0;
  for (let row = 0; row < 6; row++) {
    for (let col = 0; col < 3; col++) {
      const charIndex = Math.floor(bitIndex / 4) % cleanHash.length;
      const hexChar = cleanHash[charIndex] || '0';
      const hexVal = parseInt(hexChar, 16);
      const bit = (hexVal >> (bitIndex % 4)) & 1;
      const isFilled = bit === 1;

      grid[row]![col] = isFilled;
      grid[row]![5 - col] = isFilled; // Mirror horizontally (0→5, 1→4, 2→3)
      bitIndex++;
    }
  }

  return grid;
}

export const Glyph = memo(function Glyph({
  hash,
  level = 'error',
  size = 24,
  className = '',
}: GlyphProps) {
  const grid = React.useMemo(() => generateGrid(hash), [hash]);
  const fillColor = LEVEL_COLORS[level] || LEVEL_COLORS['error']!;
  const emptyColor = '#2A3746'; // --color-graticule

  const cellSize = 10;
  const gap = 2;
  const totalSize = 6 * cellSize + 5 * gap; // 70 units viewBox

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${totalSize} ${totalSize}`}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
      style={{ display: 'inline-block', flexShrink: 0 }}
    >
      {grid.map((row, rIdx) =>
        row.map((filled, cIdx) => {
          const x = cIdx * (cellSize + gap);
          const y = rIdx * (cellSize + gap);
          return (
            <rect
              key={`${rIdx}-${cIdx}`}
              x={x}
              y={y}
              width={cellSize}
              height={cellSize}
              rx={1}
              fill={filled ? fillColor : emptyColor}
            />
          );
        })
      )}
    </svg>
  );
});
