'use client';

import React, { useCallback, useEffect, useState } from 'react';

interface Key {
  id: string;
  key: string;
  label: string | null;
  state: 'active' | 'expiring';
  created_at: string;
  last_used_at: string | null;
  use_count: string;
  valid_until: string | null;
}

const box: React.CSSProperties = { backgroundColor: '#1B2430', border: '1px solid #2A3746', borderRadius: '6px', padding: '20px', marginBottom: '32px' };
const row: React.CSSProperties = { padding: '12px', backgroundColor: '#131A24', border: '1px solid #2A3746', borderRadius: '4px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', fontFamily: 'var(--font-mono)', fontSize: '12px', marginTop: '8px', flexWrap: 'wrap' };
const btn: React.CSSProperties = { fontSize: '12px', padding: '6px 10px', borderRadius: '4px', border: '1px solid #35455A', backgroundColor: '#243041', color: '#E8EDF2', cursor: 'pointer' };

/** Real ingest keys for the selected project: create, rotate (24 h overlap) and revoke (immediate). */
export function KeysPanel({ project }: { project: string }) {
  const [keys, setKeys] = useState<Key[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const res = await fetch(`/api/projects/${project}/keys`);
    if (!res.ok) return setError(res.status === 404 ? 'Project not found' : 'Could not load keys');
    setKeys((await res.json()).keys);
  }, [project]);

  useEffect(() => {
    setKeys(null);
    void load();
  }, [load]);

  const act = async (fn: () => Promise<Response>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      if (!res.ok) setError((await res.json().catch(() => null))?.error ?? 'Request failed');
      await load();
    } finally {
      setBusy(false);
      setConfirmRevoke(null);
    }
  };
  const post = (body: object) => () =>
    fetch(`/api/projects/${project}/keys`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  return (
    <section style={box} aria-labelledby="keys-title">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
        <div>
          <h2 id="keys-title" style={{ fontSize: '15px', fontWeight: 600, color: '#E8EDF2' }}>Ingest keys</h2>
          <p style={{ fontSize: '12px', color: '#9FB0C0', marginTop: '2px' }}>
            Keys sit in your app bundle. Rotate to swap with a 24-hour overlap; revoke a leaked key to stop it now.
          </p>
        </div>
        <button type="button" style={btn} disabled={busy} onClick={() => act(post({ label: 'new key' }))}>New key</button>
      </div>

      {error && <p role="alert" style={{ color: '#E5484D', fontSize: '12px', marginTop: '8px' }}>{error}</p>}
      {keys === null && !error && <p style={{ color: '#9FB0C0', fontSize: '12px', marginTop: '8px' }}>Loading keys…</p>}
      {keys?.length === 0 && <p style={{ color: '#9FB0C0', fontSize: '12px', marginTop: '8px' }}>No active keys: events for this project are being rejected. Create one.</p>}

      {keys?.map((k) => (
        <div key={k.id} style={row}>
          <div style={{ minWidth: 0 }}>
            <span style={{ color: k.state === 'active' ? '#3FA98A' : '#D9A23A', fontWeight: 600, marginRight: '10px' }}>
              {k.state === 'active' ? 'ACTIVE' : 'EXPIRING'}
            </span>
            <code style={{ color: '#E8EDF2', userSelect: 'all', wordBreak: 'break-all' }}>{k.key}</code>
            <span style={{ color: '#64788C', marginLeft: '12px' }}>
              {k.label ?? 'unlabelled'} · {Number(k.use_count).toLocaleString()} events
              {k.last_used_at ? ` · last used ${new Date(k.last_used_at).toLocaleString()}` : ' · never used'}
            </span>
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            {k.state === 'expiring' && k.valid_until && (
              <span style={{ color: '#D9A23A' }}>valid until {new Date(k.valid_until).toLocaleString()}</span>
            )}
            {k.state === 'active' && (
              <button type="button" style={btn} disabled={busy} onClick={() => act(post({ rotate: k.id, label: k.label ?? undefined }))}>
                Rotate
              </button>
            )}
            {confirmRevoke === k.id ? (
              <>
                <button type="button" style={{ ...btn, borderColor: '#E5484D', color: '#E5484D' }} disabled={busy}
                  onClick={() => act(() => fetch(`/api/projects/${project}/keys/${k.id}`, { method: 'DELETE' }))}>
                  Revoke now
                </button>
                <button type="button" style={btn} onClick={() => setConfirmRevoke(null)}>Cancel</button>
              </>
            ) : (
              <button type="button" style={btn} disabled={busy} onClick={() => setConfirmRevoke(k.id)}>Revoke…</button>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}
