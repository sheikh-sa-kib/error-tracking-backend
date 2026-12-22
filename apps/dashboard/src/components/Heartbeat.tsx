// ─── Heartbeat Sparkline Component (T5.3) ───
// 24-bar sparkline with log10(count + 1) scaling, 1px baseline in --color-graticule.
// Gaps represent true zero events. Hover shows tooltip with exact count and hour.

import React, { memo, useState } from 'react';

export interface HourlyBucket {
  h: string; // ISO timestamp or hour
  c: number; // Count
}

interface HeartbeatProps {
  buckets?: HourlyBucket[];
  level?: 'debug' | 'info' | 'warning' | 'error' | 'fatal';
  height?: number;
  className?: string;
}

const LEVEL_COLORS: Record<string, string> = {
  debug: '#6E7F8D',
  info: '#4EA3C7',
  warning: '#D9A23A',
  error: '#E2604A',
  fatal: '#C93A78',
};

export const Heartbeat = memo(function Heartbeat({
  buckets = [],
  level = 'error',
  height = 20,
  className = '',
}: HeartbeatProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  // Normalize to 24 buckets (last 24 hours)
  const normalized24 = React.useMemo(() => {
    const list: number[] = Array(24).fill(0);
    // Take the last 24 entries if provided
    const slice = buckets.slice(-24);
    for (let i = 0; i < slice.length; i++) {
      const idx = 24 - slice.length + i;
      list[idx] = slice[i]?.c ?? 0;
    }
    return list;
  }, [buckets]);

  const maxCount = Math.max(...normalized24, 1);
  const logMax = Math.log10(maxCount + 1);

  const baseColor = LEVEL_COLORS[level] || LEVEL_COLORS['error']!;
  const peakIndex = normalized24.indexOf(maxCount);

  // Accessible description
  const ariaLabel = `Events per hour over 24 hours, peak ${maxCount} at hour ${peakIndex}`;

  const barWidth = 3;
  const barGap = 1;
  const totalWidth = 24 * barWidth + 23 * barGap; // 95px

  return (
    <div
      className={`heartbeat-container ${className}`}
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'flex-end',
        height: `${height}px`,
        width: `${totalWidth}px`,
      }}
      role="img"
      aria-label={ariaLabel}
      tabIndex={0}
      onMouseLeave={() => setHoveredIndex(null)}
    >
      {/* 1px baseline */}
      <div
        style={{
          position: 'absolute',
          bottom: 0,
          left: 0,
          right: 0,
          height: '1px',
          backgroundColor: '#2A3746', // --color-graticule
          zIndex: 1,
        }}
      />

      {/* 24 Bars */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          gap: `${barGap}px`,
          height: '100%',
          width: '100%',
          zIndex: 2,
        }}
      >
        {normalized24.map((count, i) => {
          if (count === 0) {
            // True zero: gap, no bar
            return (
              <div
                key={i}
                style={{ width: `${barWidth}px`, height: '100%', cursor: 'pointer' }}
                onMouseEnter={() => setHoveredIndex(i)}
              />
            );
          }

          // Log scale height with minimum 1px
          const logVal = Math.log10(count + 1);
          const ratio = logMax > 0 ? logVal / logMax : 0;
          const barH = Math.max(1, Math.round(ratio * (height - 2)));
          const isPeak = count === maxCount;
          const opacity = isPeak ? 1.0 : 0.7;

          return (
            <div
              key={i}
              style={{
                width: `${barWidth}px`,
                height: `${barH}px`,
                backgroundColor: baseColor,
                opacity,
                borderRadius: '1px 1px 0 0',
                cursor: 'pointer',
                transition: 'height 0.2s ease, opacity 0.1s ease',
              }}
              onMouseEnter={() => setHoveredIndex(i)}
            />
          );
        })}
      </div>

      {/* Hover Tooltip */}
      {hoveredIndex !== null && (
        <div
          style={{
            position: 'absolute',
            bottom: `${height + 4}px`,
            left: `${Math.min(Math.max(hoveredIndex * 4 - 20, 0), totalWidth - 60)}px`,
            backgroundColor: '#0E141B',
            border: '1px solid #35455A',
            borderRadius: '3px',
            padding: '2px 6px',
            fontSize: '11px',
            fontFamily: 'var(--font-mono)',
            whiteSpace: 'nowrap',
            color: '#E8EDF2',
            pointerEvents: 'none',
            zIndex: 10,
            boxShadow: '0 4px 12px rgba(0,0,0,0.5)',
          }}
        >
          {23 - hoveredIndex}h ago: <strong>{normalized24[hoveredIndex]}</strong>
        </div>
      )}
    </div>
  );
});
