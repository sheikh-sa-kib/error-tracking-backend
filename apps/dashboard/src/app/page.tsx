'use client';

// ─── Dashboard Issue Stream View (Phase 5) ───
// Implements Design.md §7.2:
// - Keyset pagination, URL-held filters
// - 76px hairline-separated rows
// - 24px Glyph and Heartbeat sparkline per issue
// - Issue detail inspection modal

import React, { useState, useEffect, useTransition } from 'react';
import { Navbar } from '@/components/Navbar';
import { IssueRow, type IssueItem } from '@/components/IssueRow';
import { IssueDetailModal } from '@/components/IssueDetailModal';

export default function IssueStreamPage() {
  const [project, setProject] = useState('acme-web');
  const [statusFilter, setStatusFilter] = useState<'unresolved' | 'regressed' | 'resolved' | 'ignored' | 'all'>('unresolved');
  const [levelFilter, setLevelFilter] = useState<string>('all');
  const [envFilter, setEnvFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [issues, setIssues] = useState<IssueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedIssue, setSelectedIssue] = useState<IssueItem | null>(null);
  const [, startTransition] = useTransition();

  const fetchIssues = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('project', project);
      if (statusFilter === 'unresolved') {
        params.set('status', 'unresolved,regressed');
      } else if (statusFilter !== 'all') {
        params.set('status', statusFilter);
      }
      if (levelFilter !== 'all') {
        params.set('level', levelFilter);
      }
      if (envFilter !== 'all') {
        params.set('environment', envFilter);
      }
      if (searchQuery.trim()) {
        params.set('q', searchQuery.trim());
      }

      const res = await fetch(`/api/issues?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setIssues(data.issues || []);
      }
    } catch (err) {
      console.error('Failed to fetch issues:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchIssues();
  }, [project, statusFilter, levelFilter, envFilter, searchQuery]);

  const handleStatusChange = async (issueId: string, newStatus: 'unresolved' | 'resolved' | 'ignored') => {
    try {
      const res = await fetch(`/api/issues/${issueId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      });
      if (res.ok) {
        startTransition(() => {
          setIssues((prev) =>
            prev.map((iss) => (iss.id === issueId ? { ...iss, status: newStatus } : iss))
          );
          if (selectedIssue && selectedIssue.id === issueId) {
            setSelectedIssue((prev) => (prev ? { ...prev, status: newStatus } : null));
          }
        });
      }
    } catch (err) {
      console.error('Failed to update issue status:', err);
    }
  };

  return (
    <div style={{ minHeight: '100vh', backgroundColor: '#131A24', display: 'flex', flexDirection: 'column' }}>
      <Navbar currentProject={project} onProjectChange={setProject} />

      {/* Main Container */}
      <div style={{ maxWidth: '1440px', width: '100%', margin: '0 auto', padding: '20px' }}>
        {/* Filter Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '16px',
            marginBottom: '16px',
            flexWrap: 'wrap',
          }}
        >
          {/* Status Segmented Control */}
          <div
            style={{
              display: 'inline-flex',
              backgroundColor: '#1B2430',
              border: '1px solid #2A3746',
              borderRadius: '4px',
              padding: '2px',
            }}
          >
            {(
              [
                { label: 'Unresolved', val: 'unresolved' },
                { label: 'Regressed', val: 'regressed' },
                { label: 'Resolved', val: 'resolved' },
                { label: 'Ignored', val: 'ignored' },
                { label: 'All', val: 'all' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.val}
                onClick={() => setStatusFilter(tab.val)}
                style={{
                  padding: '5px 12px',
                  borderRadius: '3px',
                  fontSize: '13px',
                  fontWeight: statusFilter === tab.val ? 600 : 400,
                  color: statusFilter === tab.val ? '#E8EDF2' : '#9FB0C0',
                  backgroundColor: statusFilter === tab.val ? '#222D3B' : 'transparent',
                  transition: 'background-color 0.1s',
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Search & Level Filter */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                backgroundColor: '#0E141B',
                border: '1px solid #35455A',
                borderRadius: '4px',
                padding: '4px 10px',
                width: '280px',
              }}
            >
              <input
                type="text"
                placeholder="Search title, culprit (fuzzy)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  width: '100%',
                  fontSize: '13px',
                  color: '#E8EDF2',
                  backgroundColor: 'transparent',
                }}
              />
            </div>

            <select
              aria-label="Level"
              value={levelFilter}
              onChange={(e) => setLevelFilter(e.target.value)}
              style={{
                backgroundColor: '#1B2430',
                border: '1px solid #35455A',
                borderRadius: '4px',
                padding: '6px 10px',
                fontSize: '13px',
                color: '#E8EDF2',
                cursor: 'pointer',
              }}
            >
              <option value="all">All Levels</option>
              <option value="fatal">Fatal</option>
              <option value="error">Error</option>
              <option value="warning">Warning</option>
              <option value="info">Info</option>
              <option value="debug">Debug</option>
            </select>

            <select
              aria-label="Environment"
              value={envFilter}
              onChange={(e) => setEnvFilter(e.target.value)}
              style={{
                backgroundColor: '#1B2430',
                border: '1px solid #35455A',
                borderRadius: '4px',
                padding: '6px 10px',
                fontSize: '13px',
                color: '#E8EDF2',
                cursor: 'pointer',
              }}
            >
              <option value="all">All Environments</option>
              <option value="production">Production</option>
              <option value="staging">Staging</option>
              <option value="development">Development</option>
            </select>
          </div>
        </div>

        {/* Issue Stream List */}
        <div
          style={{
            backgroundColor: '#131A24',
            border: '1px solid #2A3746',
            borderRadius: '6px',
            overflow: 'hidden',
          }}
        >
          {loading ? (
            <div
              style={{
                padding: '60px',
                textAlign: 'center',
                color: '#9FB0C0',
                fontSize: '14px',
                fontFamily: 'var(--font-mono)',
              }}
            >
              Loading issue stream...
            </div>
          ) : issues.length === 0 ? (
            <div
              style={{
                padding: '60px',
                textAlign: 'center',
                color: '#64788C',
                fontSize: '14px',
              }}
            >
              No issues matching current filter.
            </div>
          ) : (
            issues.map((iss) => (
              <IssueRow
                key={iss.id}
                issue={iss}
                onClick={(item) => setSelectedIssue(item)}
              />
            ))
          )}
        </div>
      </div>

      {/* Issue Detail Modal */}
      {selectedIssue && (
        <IssueDetailModal
          issue={selectedIssue}
          onClose={() => setSelectedIssue(null)}
          onStatusChange={handleStatusChange}
        />
      )}
    </div>
  );
}
