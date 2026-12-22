'use client';

// ─── Settings, Keys, Artifacts, and DLQ Management (T5.6, T5.7) ───
// - Ingest keys with 24h rotation overlap display
// - Source map artifacts management
// - Dead letter queue viewer with Replay action

import React, { useState, useEffect } from 'react';
import { KeysPanel } from '@/components/KeysPanel';
import { NewProjectForm } from '@/components/NewProjectForm';
import { Navbar } from '@/components/Navbar';

export default function SettingsPage() {
  const [project, setProject] = useState('acme-web');
  const [dlqRows, setDlqRows] = useState<any[]>([]);
  const [replayingId, setReplayingId] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/dlq')
      .then((r) => r.json())
      .then((data) => setDlqRows(data.deadLetters || []))
      .catch(console.error);
  }, []);

  const handleReplay = async (id: string) => {
    setReplayingId(id);
    try {
      const res = await fetch('/api/dlq', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      if (res.ok) {
        setDlqRows((prev) =>
          prev.map((r) => (r.id === id ? { ...r, replayed_at: new Date().toISOString() } : r))
        );
      }
    } catch (err) {
      console.error('Replay failed:', err);
    } finally {
      setReplayingId(null);
    }
  };

  return (
    <div style={{ minHeight: '100vh', backgroundColor: '#131A24' }}>
      <Navbar currentProject={project} onProjectChange={setProject} />

      <div style={{ maxWidth: '1000px', margin: '0 auto', padding: '32px 20px' }}>
        <h1 style={{ fontSize: '20px', fontWeight: 600, color: '#E8EDF2', marginBottom: '8px' }}>
          Project Settings: {project}
        </h1>
        <p style={{ color: '#9FB0C0', fontSize: '14px', marginBottom: '32px' }}>
          Manage client ingest keys with rotation windows, source map artifacts, and dead letter replays.
        </p>

        <KeysPanel project={project} />

        <NewProjectForm onCreated={setProject} />

        {/* Section 2: Source Map Artifacts (T5.6) */}
        <div
          style={{
            backgroundColor: '#1B2430',
            border: '1px solid #2A3746',
            borderRadius: '6px',
            padding: '20px',
            marginBottom: '32px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
            <div>
              <h2 style={{ fontSize: '15px', fontWeight: 600, color: '#E8EDF2' }}>
                Release Artifacts & Source Maps
              </h2>
              <p style={{ fontSize: '12px', color: '#9FB0C0', marginTop: '2px' }}>
                Uploaded source maps for resolving minified production bundle stack traces.
              </p>
            </div>
          </div>

          <div
            style={{
              padding: '12px',
              backgroundColor: '#131A24',
              border: '1px solid #2A3746',
              borderRadius: '4px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontFamily: 'var(--font-mono)',
              fontSize: '12px',
            }}
          >
            <div>
              <span style={{ color: '#4EA3C7', fontWeight: 600, marginRight: '10px' }}>
                web@1.4.2
              </span>
              <span style={{ color: '#E8EDF2' }}>app.4f2a.js.map</span>
              <span style={{ color: '#64788C', marginLeft: '12px' }}>(285 bytes · SHA: f783cb78…)</span>
            </div>
            <span style={{ color: '#3FA98A' }}>AVAILABLE</span>
          </div>
        </div>

        {/* Section 3: Dead Letter Queue (T4.6, T5.7) */}
        <div
          style={{
            backgroundColor: '#1B2430',
            border: '1px solid #2A3746',
            borderRadius: '6px',
            padding: '20px',
          }}
        >
          <h2 style={{ fontSize: '15px', fontWeight: 600, color: '#E8EDF2', marginBottom: '4px' }}>
            Dead Letter Queue (DLQ)
          </h2>
          <p style={{ fontSize: '12px', color: '#9FB0C0', marginBottom: '16px' }}>
            Poison pills and unrecoverable events stored for inspection and manual replay.
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {dlqRows.map((dlq) => (
              <div
                key={dlq.id}
                style={{
                  padding: '12px',
                  backgroundColor: '#131A24',
                  border: '1px solid #2A3746',
                  borderRadius: '4px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '12px',
                }}
              >
                <div>
                  <div style={{ color: '#E2604A', fontWeight: 600, marginBottom: '2px' }}>
                    {dlq.error_message}
                  </div>
                  <div style={{ color: '#64788C', fontSize: '11px' }}>
                    job: {dlq.job_id} · attempts: {dlq.attempts}
                  </div>
                </div>

                <div>
                  {dlq.replayed_at ? (
                    <span style={{ color: '#3FA98A', fontSize: '11px' }}>REPLAYED</span>
                  ) : (
                    <button
                      disabled={replayingId === dlq.id}
                      onClick={() => handleReplay(dlq.id)}
                      style={{
                        padding: '4px 10px',
                        backgroundColor: '#222D3B',
                        border: '1px solid #35455A',
                        borderRadius: '3px',
                        color: '#E8EDF2',
                        fontSize: '11px',
                        fontWeight: 600,
                      }}
                    >
                      {replayingId === dlq.id ? 'Replaying...' : 'Replay Job'}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
