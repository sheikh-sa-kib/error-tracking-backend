'use client';

// ─── Instrument Strip Component (Design §7.1) ───
// 40px live persistent metric gauge strip with graticule measurement ticks.

import React, { useState, useEffect } from 'react';

export function InstrumentStrip() {
  // null until the first real reading: invented numbers on screen read as live data
  const [stats, setStats] = useState<{
    acceptedPerMin: number;
    processedPerSec: number;
    queueLagSeconds: number;
    dlqCount: number;
    samplingTier: string;
  } | null>(null);

  useEffect(() => {
    // Poll stats from API every 3s
    const fetchStats = async () => {
      try {
        const res = await fetch('/api/stats/instruments');
        if (res.ok) {
          const data = await res.json();
          setStats(data);
        }
      } catch {
        // Keep prior state on network blip
      }
    };

    void fetchStats();
    const timer = setInterval(fetchStats, 3000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div
      style={{
        backgroundColor: '#0E141B', // --color-well
        borderBottom: '1px solid #2A3746', // --color-graticule
        position: 'relative',
        userSelect: 'none',
      }}
    >
      <div
        style={{
          height: '40px',
          display: 'flex',
          alignItems: 'center',
          padding: '0 16px',
          gap: '24px',
          fontSize: '12px',
          fontFamily: 'var(--font-mono)',
          color: '#9FB0C0',
          overflowX: 'auto',
        }}
      >
        {/* Accepted Rate */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          <span style={{ color: '#64788C' }}>ACCEPTED:</span>
          <span style={{ color: '#E8EDF2', fontWeight: 600 }}>
            {stats ? `${stats.acceptedPerMin.toLocaleString()}/min` : '—'}
          </span>
          <span style={{ color: '#3FA98A', fontSize: '11px' }}>▁▃▅█▇▅</span>
        </div>

        <span style={{ color: '#2A3746' }}>│</span>

        {/* Processed Rate */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          <span style={{ color: '#64788C' }}>PROCESSED:</span>
          <span style={{ color: '#E8EDF2', fontWeight: 600 }}>
            {stats ? `${stats.processedPerSec.toLocaleString()}/s` : '—'}
          </span>
          <span style={{ color: '#4EA3C7', fontSize: '11px' }}>▅▅▄▅▅▆</span>
        </div>

        <span style={{ color: '#2A3746' }}>│</span>

        {/* Queue Lag */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          <span style={{ color: '#64788C' }}>QUEUE LAG:</span>
          <span
            style={{
              color: (stats?.queueLagSeconds ?? 0) > 10 ? '#D9A23A' : '#E8EDF2',
              fontWeight: 600,
            }}
          >
            {stats ? `${stats.queueLagSeconds}s` : '—'}
          </span>
          <span style={{ color: '#3FA98A', fontSize: '11px' }}>▁▁▂</span>
        </div>

        <span style={{ color: '#2A3746' }}>│</span>

        {/* DLQ Count */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          <span style={{ color: '#64788C' }}>DEAD LETTER:</span>
          <span
            style={{
              color: (stats?.dlqCount ?? 0) > 0 ? '#E2604A' : '#3FA98A',
              fontWeight: 600,
            }}
          >
            DLQ {stats ? stats.dlqCount : '—'}
          </span>
        </div>

        <span style={{ color: '#2A3746' }}>│</span>

        {/* Sampling tier */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          <span style={{ color: '#64788C' }}>SAMPLING:</span>
          <span style={{ color: '#3FA98A', fontWeight: 500, fontSize: '11px' }}>
            {stats ? stats.samplingTier : 'connecting…'}
          </span>
        </div>
      </div>

      {/* Graticule Measurement Ruler (The aesthetic touch from Design.md §7.1) */}
      <div
        style={{
          height: '4px',
          width: '100%',
          backgroundImage:
            'radial-gradient(circle, #2A3746 1px, transparent 1px)',
          backgroundSize: '16px 4px',
          opacity: 0.8,
        }}
      />
    </div>
  );
}
