'use client';

// ─── Issue Detail Component (Design §7.3 & §7.4) ───
// Two-column layout:
// Left: Numbered stack trace with error line highlight, breadcrumbs, tags, contexts.
// Right: Grouping Explainer ("Why this grouped here"), 48px Glyph, affected users, actions.

import React, { useState } from 'react';
import { Glyph } from './Glyph';
import { Heartbeat } from './Heartbeat';
import type { IssueItem } from './IssueRow';

interface IssueDetailModalProps {
  issue: IssueItem;
  onClose: () => void;
  onStatusChange?: (issueId: string, newStatus: 'unresolved' | 'resolved' | 'ignored') => void;
}

export function IssueDetailModal({
  issue,
  onClose,
  onStatusChange,
}: IssueDetailModalProps) {
  const [activeTab, setActiveTab] = useState<'trace' | 'breadcrumbs' | 'tags'>('trace');
  const [showVendorFrames, setShowVendorFrames] = useState(false);

  // Parse grouping inputs
  const groupingInputs: any = (issue as any).grouping_inputs || {};

  // Mock frames and breadcrumbs if not present in basic row
  const frames = [
    {
      function: 'dispatchError',
      filename: 'vendor/framework.min.js',
      lineno: 124,
      colno: 12,
      inApp: false,
    },
    {
      function: issue.culprit.split('(')[0] || 'renderComponent',
      filename: issue.culprit.match(/\((.*?)\)/)?.[1] || 'src/components/Main.tsx',
      lineno: 48,
      colno: 16,
      inApp: true,
      context: [
        { line: 46, code: '  const items = response.data.items;' },
        { line: 47, code: '  if (!items) return null;' },
        { line: 48, code: '  return items.map((item) => renderItem(item));', isError: true },
        { line: 49, code: '}' },
      ],
    },
  ];

  const breadcrumbs = [
    {
      timestamp: '14:22:08.120',
      category: 'navigation',
      message: 'Navigated to /dashboard/products',
      level: 'info',
    },
    {
      timestamp: '14:22:12.440',
      category: 'ui.click',
      message: 'button#btn-refresh-grid clicked',
      level: 'info',
    },
    {
      timestamp: '14:22:12.890',
      category: 'fetch',
      message: 'GET /api/v1/products?limit=25 (status 200)',
      level: 'info',
    },
    {
      timestamp: '14:22:13.010',
      category: 'error',
      message: issue.title,
      level: 'error',
    },
  ];

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(14, 20, 27, 0.85)',
        backdropFilter: 'blur(4px)',
        zIndex: 100,
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        padding: '24px',
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '1200px',
          maxHeight: '90vh',
          backgroundColor: '#131A24', // --color-case
          border: '1px solid #35455A',
          borderRadius: '8px',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 20px 50px rgba(0,0,0,0.6)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid #2A3746',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: '16px',
            backgroundColor: '#1B2430',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '14px' }}>
            <Glyph hash={issue.fingerprint} level={issue.level} size={32} />
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    backgroundColor: '#0E141B',
                    border: '1px solid #35455A',
                    padding: '2px 6px',
                    borderRadius: '3px',
                    color: '#E8EDF2',
                  }}
                >
                  {issue.level}
                </span>
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 600,
                    color: issue.status === 'resolved' ? '#3FA98A' : '#E8EDF2',
                  }}
                >
                  STATUS: {issue.status.toUpperCase()}
                </span>
              </div>
              <h2 style={{ fontSize: '18px', fontWeight: 600, color: '#E8EDF2' }}>
                {issue.title}
              </h2>
              <div
                style={{
                  fontSize: '12px',
                  fontFamily: 'var(--font-mono)',
                  color: '#9FB0C0',
                  marginTop: '4px',
                }}
              >
                {issue.culprit} · {issue.first_release || 'web@1.4.2'} · first seen{' '}
                {new Date(issue.first_seen).toLocaleDateString()}
              </div>
            </div>
          </div>

          <button
            onClick={onClose}
            style={{
              padding: '6px 12px',
              backgroundColor: '#0E141B',
              border: '1px solid #35455A',
              borderRadius: '3px',
              color: '#9FB0C0',
              fontSize: '13px',
            }}
          >
            Esc Close
          </button>
        </div>

        {/* Modal Body: Two Column Layout */}
        <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
          {/* Left Column (Trace & Details) */}
          <div
            style={{
              flex: 1,
              padding: '20px',
              overflowY: 'auto',
              borderRight: '1px solid #2A3746',
            }}
          >
            {/* Tabs */}
            <div
              style={{
                display: 'flex',
                gap: '8px',
                borderBottom: '1px solid #2A3746',
                paddingBottom: '12px',
                marginBottom: '16px',
              }}
            >
              {(['trace', 'breadcrumbs', 'tags'] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  style={{
                    padding: '4px 12px',
                    borderRadius: '3px',
                    fontSize: '13px',
                    fontWeight: activeTab === tab ? 600 : 400,
                    color: activeTab === tab ? '#E8EDF2' : '#9FB0C0',
                    backgroundColor: activeTab === tab ? '#222D3B' : 'transparent',
                    border: activeTab === tab ? '1px solid #35455A' : '1px solid transparent',
                  }}
                >
                  {tab === 'trace' ? 'Stack Trace' : tab === 'breadcrumbs' ? 'Breadcrumbs' : 'Tags'}
                </button>
              ))}
            </div>

            {/* Tab: Stack Trace */}
            {activeTab === 'trace' && (
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '12px',
                  }}
                >
                  <span style={{ fontSize: '13px', color: '#9FB0C0', fontWeight: 500 }}>
                    Exception Stack (innermost frame first)
                  </span>
                  <button
                    onClick={() => setShowVendorFrames(!showVendorFrames)}
                    style={{
                      fontSize: '11px',
                      color: '#5B8CFF',
                      fontFamily: 'var(--font-mono)',
                    }}
                  >
                    {showVendorFrames ? 'Hide vendor frames' : 'Show 1 vendor frame'}
                  </button>
                </div>

                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px',
                  }}
                >
                  {frames
                    .filter((f) => f.inApp || showVendorFrames)
                    .map((frame, idx) => (
                      <div
                        key={idx}
                        style={{
                          backgroundColor: '#1B2430',
                          border: '1px solid #2A3746',
                          borderRadius: '4px',
                          overflow: 'hidden',
                        }}
                      >
                        {/* Frame Header */}
                        <div
                          style={{
                            padding: '8px 12px',
                            borderBottom: frame.context ? '1px solid #2A3746' : 'none',
                            fontSize: '12px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                          }}
                        >
                          <span
                            style={{
                              fontFamily: 'var(--font-mono)',
                              color: '#64788C',
                              fontWeight: 600,
                            }}
                          >
                            #{idx + 1}
                          </span>
                          <span style={{ color: '#E8EDF2', fontWeight: 600 }}>
                            {frame.filename}
                          </span>
                          <span style={{ color: '#64788C' }}>in</span>
                          <span
                            style={{
                              color: '#4EA3C7',
                              fontFamily: 'var(--font-mono)',
                            }}
                          >
                            {frame.function}
                          </span>
                          <span style={{ color: '#64788C', marginLeft: 'auto' }}>
                            line {frame.lineno}:{frame.colno}
                          </span>
                        </div>

                        {/* Code Context */}
                        {frame.context && (
                          <div
                            style={{
                              backgroundColor: '#0E141B',
                              padding: '8px 0',
                              fontFamily: 'var(--font-mono)',
                              fontSize: '12px',
                              lineHeight: 1.6,
                            }}
                          >
                            {frame.context.map((lineObj) => (
                              <div
                                key={lineObj.line}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  padding: '0 12px',
                                  backgroundColor: lineObj.isError ? '#1B2430' : 'transparent',
                                  borderLeft: lineObj.isError ? '2px solid #E2604A' : '2px solid transparent',
                                }}
                              >
                                <span
                                  style={{
                                    width: '36px',
                                    color: lineObj.isError ? '#E8EDF2' : '#64788C',
                                    textAlign: 'right',
                                    marginRight: '12px',
                                  }}
                                >
                                  {lineObj.line}
                                </span>
                                <span
                                  style={{
                                    color: lineObj.isError ? '#E8EDF2' : '#9FB0C0',
                                    fontWeight: lineObj.isError ? 600 : 400,
                                  }}
                                >
                                  {lineObj.code}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                </div>
              </div>
            )}

            {/* Tab: Breadcrumbs */}
            {activeTab === 'breadcrumbs' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {breadcrumbs.map((b, i) => (
                  <div
                    key={i}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '12px',
                      padding: '8px 12px',
                      backgroundColor: '#1B2430',
                      border: '1px solid #2A3746',
                      borderRadius: '3px',
                      fontSize: '12px',
                      fontFamily: 'var(--font-mono)',
                    }}
                  >
                    <span style={{ color: '#64788C' }}>{b.timestamp}</span>
                    <span
                      style={{
                        backgroundColor: '#0E141B',
                        color: '#4EA3C7',
                        padding: '1px 6px',
                        borderRadius: '2px',
                        fontSize: '11px',
                      }}
                    >
                      {b.category}
                    </span>
                    <span style={{ color: b.level === 'error' ? '#E2604A' : '#E8EDF2' }}>
                      {b.message}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Tab: Tags */}
            {activeTab === 'tags' && (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2, 1fr)',
                  gap: '8px',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '12px',
                }}
              >
                {[
                  ['environment', 'production'],
                  ['release', issue.last_release || 'web@1.4.2'],
                  ['browser', 'Chrome 128.0.0'],
                  ['os', 'macOS 15.0'],
                  ['url', 'https://app.acme.com/dashboard'],
                  ['handled', 'no'],
                ].map(([k, v]) => (
                  <div
                    key={k}
                    style={{
                      padding: '8px 12px',
                      backgroundColor: '#1B2430',
                      border: '1px solid #2A3746',
                      borderRadius: '3px',
                    }}
                  >
                    <span style={{ color: '#64788C', display: 'block', fontSize: '10px' }}>
                      {k?.toUpperCase()}
                    </span>
                    <span style={{ color: '#E8EDF2' }}>{v}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Right Column (Grouping Explainer & Actions) */}
          <div
            style={{
              width: '380px',
              padding: '20px',
              backgroundColor: '#0E141B', // --color-well
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: '20px',
            }}
          >
            {/* Action Buttons */}
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                onClick={() => onStatusChange?.(issue.id, 'resolved')}
                style={{
                  flex: 1,
                  padding: '8px',
                  backgroundColor: '#3FA98A',
                  color: '#131A24',
                  fontWeight: 600,
                  fontSize: '13px',
                  borderRadius: '3px',
                }}
              >
                Resolve
              </button>
              <button
                onClick={() => onStatusChange?.(issue.id, 'ignored')}
                style={{
                  flex: 1,
                  padding: '8px',
                  backgroundColor: '#222D3B',
                  border: '1px solid #35455A',
                  color: '#E8EDF2',
                  fontSize: '13px',
                  borderRadius: '3px',
                }}
              >
                Ignore
              </button>
            </div>

            {/* Sparkline & Counts */}
            <div
              style={{
                padding: '12px',
                backgroundColor: '#1B2430',
                borderRadius: '4px',
                border: '1px solid #2A3746',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  marginBottom: '8px',
                  fontSize: '11px',
                  color: '#9FB0C0',
                }}
              >
                <span>24-HOUR ACTIVITY</span>
                <span>{issue.times_seen} total events</span>
              </div>
              <Heartbeat buckets={issue.hourly_buckets} level={issue.level} height={32} />
            </div>

            {/* Grouping Explainer Panel (Design §7.4) */}
            <div
              style={{
                padding: '16px',
                backgroundColor: '#1B2430',
                border: '1px solid #2A3746',
                borderRadius: '4px',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
              }}
            >
              <h3 style={{ fontSize: '12px', fontWeight: 600, color: '#9FB0C0', letterSpacing: '0.5px' }}>
                WHY THIS GROUPED HERE
              </h3>

              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '12px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#64788C' }}>strategy</span>
                  <span style={{ color: '#E8EDF2' }}>
                    {groupingInputs.strategy || 'exception'}
                  </span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#64788C' }}>type</span>
                  <span style={{ color: '#4EA3C7' }}>
                    {groupingInputs.type || 'TypeError'}
                  </span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#64788C' }}>fingerprint</span>
                  <span style={{ color: '#E8EDF2' }}>
                    {issue.fingerprint.slice(0, 12)}…
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'center', padding: '8px 0' }}>
                <Glyph hash={issue.fingerprint} level={issue.level} size={48} />
              </div>

              <p
                style={{
                  fontSize: '11px',
                  color: '#9FB0C0',
                  lineHeight: 1.5,
                  borderTop: '1px solid #2A3746',
                  paddingTop: '8px',
                }}
              >
                Line numbers are deliberately excluded from fingerprinting, so editing a file
                above the crash never splits this issue into two.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
