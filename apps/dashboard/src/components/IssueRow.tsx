'use client';

// ─── Issue Stream Row Component (Design §7.2) ───
// 76px tall, hairline separated, left severity edge bar (2px..6px),
// 24px Glyph, Heartbeat sparkline, and tabular counts.

import React from 'react';
import { Glyph } from './Glyph';
import { Heartbeat, type HourlyBucket } from './Heartbeat';

export interface IssueItem {
  id: string;
  fingerprint: string;
  title: string;
  culprit: string;
  level: 'debug' | 'info' | 'warning' | 'error' | 'fatal';
  status: 'unresolved' | 'resolved' | 'ignored' | 'regressed';
  first_seen: string;
  last_seen: string;
  times_seen: number;
  users_affected: number;
  first_release?: string;
  last_release?: string;
  hourly_buckets?: HourlyBucket[];
}

interface IssueRowProps {
  issue: IssueItem;
  isSelected?: boolean;
  onSelect?: (id: string) => void;
  onClick?: (issue: IssueItem) => void;
}

const LEVEL_BAR_WIDTH: Record<string, number> = {
  debug: 2,
  info: 3,
  warning: 4,
  error: 5,
  fatal: 6,
};

const LEVEL_COLORS: Record<string, string> = {
  debug: '#6E7F8D',
  info: '#4EA3C7',
  warning: '#D9A23A',
  error: '#E2604A',
  fatal: '#C93A78',
};

export function IssueRow({ issue, isSelected, onSelect, onClick }: IssueRowProps) {
  const isResolved = issue.status === 'resolved';
  const isIgnored = issue.status === 'ignored';
  const isRegressed = issue.status === 'regressed';

  const barWidth = LEVEL_BAR_WIDTH[issue.level] || 4;
  const barColor = isResolved
    ? '#3FA98A'
    : isIgnored
    ? '#55657A'
    : LEVEL_COLORS[issue.level] || LEVEL_COLORS['error']!;

  const opacity = isResolved ? 0.55 : isIgnored ? 0.4 : 1.0;

  return (
    <div
      onClick={() => onClick?.(issue)}
      style={{
        height: '76px',
        display: 'flex',
        alignItems: 'center',
        borderBottom: '1px solid #2A3746', // --color-graticule
        position: 'relative',
        cursor: 'pointer',
        opacity,
        backgroundColor: isSelected ? '#222D3B' : 'transparent',
        outline: isSelected ? '1px inset #5B8CFF' : 'none',
        transition: 'background-color 0.15s ease',
      }}
      onMouseEnter={(e) => {
        if (!isSelected) {
          e.currentTarget.style.backgroundColor = '#1B2430'; // --color-panel
        }
      }}
      onMouseLeave={(e) => {
        if (!isSelected) {
          e.currentTarget.style.backgroundColor = 'transparent';
        }
      }}
    >
      {/* Left Severity Edge Bar */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          bottom: 0,
          width: `${barWidth}px`,
          backgroundColor: barColor,
          zIndex: 3,
        }}
      >
        {/* Regressed notch indicator (Design §7.2) */}
        {isRegressed && (
          <div
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              height: '3px',
              backgroundColor: '#E8EDF2',
            }}
          />
        )}
      </div>

      {/* Row Contents */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          width: '100%',
          padding: '0 20px 0 16px',
          gap: '16px',
        }}
      >
        {/* Checkbox (optional select) */}
        <input
          type="checkbox"
          checked={isSelected}
          onChange={(e) => {
            e.stopPropagation();
            onSelect?.(issue.id);
          }}
          onClick={(e) => e.stopPropagation()}
          style={{ cursor: 'pointer', accentColor: '#5B8CFF' }}
        />

        {/* 24px Glyph */}
        <Glyph hash={issue.fingerprint} level={issue.level} size={24} />

        {/* Title and metadata */}
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              fontSize: '14px',
              fontWeight: 500,
              color: '#E8EDF2',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{issue.title}</span>
            {isRegressed && (
              <span
                style={{
                  fontSize: '10px',
                  fontWeight: 600,
                  backgroundColor: '#E2604A',
                  color: '#131A24',
                  padding: '1px 5px',
                  borderRadius: '2px',
                  textTransform: 'uppercase',
                }}
              >
                REGRESSED
              </span>
            )}
            {isResolved && (
              <span
                style={{
                  fontSize: '10px',
                  fontWeight: 600,
                  backgroundColor: '#3FA98A',
                  color: '#131A24',
                  padding: '1px 5px',
                  borderRadius: '2px',
                  textTransform: 'uppercase',
                }}
              >
                RESOLVED
              </span>
            )}
            {isIgnored && (
              <span
                style={{
                  fontSize: '10px',
                  fontWeight: 600,
                  backgroundColor: '#55657A',
                  color: '#E8EDF2',
                  padding: '1px 5px',
                  borderRadius: '2px',
                  textTransform: 'uppercase',
                }}
              >
                IGNORED
              </span>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              fontSize: '12px',
              color: '#9FB0C0',
              fontFamily: 'var(--font-mono)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            <span style={{ color: '#E8EDF2' }}>{issue.culprit}</span>
            <span style={{ color: '#2A3746' }}>·</span>
            {issue.last_release && (
              <>
                <span style={{ color: '#64788C' }}>{issue.last_release}</span>
                <span style={{ color: '#2A3746' }}>·</span>
              </>
            )}
            <span style={{ color: '#64788C' }}>
              last seen {formatRelativeTime(issue.last_seen)}
            </span>
          </div>
        </div>

        {/* 24-bar Heartbeat Sparkline */}
        <div style={{ display: 'flex', alignItems: 'center', marginLeft: 'auto' }}>
          <Heartbeat
            buckets={issue.hourly_buckets}
            level={issue.level}
            height={22}
          />
        </div>

        {/* Counts (Events & Users Affected) */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
            minWidth: '80px',
            fontFamily: 'var(--font-mono)',
            fontSize: '13px',
          }}
        >
          <div style={{ color: '#E8EDF2', fontWeight: 600 }}>
            {Number(issue.times_seen).toLocaleString()}
            <span style={{ color: '#64788C', fontSize: '11px', marginLeft: '4px' }}>events</span>
          </div>
          <div style={{ color: '#9FB0C0', fontSize: '11px' }}>
            {Number(issue.users_affected).toLocaleString()}
            <span style={{ color: '#64788C', fontSize: '10px', marginLeft: '4px' }}>users</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function formatRelativeTime(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
