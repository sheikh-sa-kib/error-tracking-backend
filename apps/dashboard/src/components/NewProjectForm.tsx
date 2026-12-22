'use client';

import React, { useState } from 'react';

const input: React.CSSProperties = { backgroundColor: '#131A24', border: '1px solid #35455A', borderRadius: '4px', padding: '6px 10px', fontSize: '13px', color: '#E8EDF2' };

/** Creates a project and shows its first ingest key once. */
export function NewProjectForm({ onCreated }: { onCreated: (slug: string) => void }) {
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [platform, setPlatform] = useState('javascript');
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ slug: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, slug, platform }),
    });
    const body = await res.json().catch(() => null);
    setBusy(false);
    if (!res.ok) return setError(body?.error ?? 'Could not create project');
    setCreated({ slug: body.project.slug, key: body.key.key });
    setName('');
    setSlug('');
    onCreated(body.project.slug);
  };

  return (
    <section style={{ backgroundColor: '#1B2430', border: '1px solid #2A3746', borderRadius: '6px', padding: '20px', marginBottom: '32px' }} aria-labelledby="new-project">
      <h2 id="new-project" style={{ fontSize: '15px', fontWeight: 600, color: '#E8EDF2', marginBottom: '12px' }}>New project</h2>
      <form onSubmit={submit} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', color: '#9FB0C0' }}>
          Name
          <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} style={input} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', color: '#9FB0C0' }}>
          Slug
          <input required pattern="[a-z0-9][a-z0-9-]{1,38}[a-z0-9]" title="lowercase letters, digits and dashes" value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase())} style={input} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', color: '#9FB0C0' }}>
          Platform
          <select value={platform} onChange={(e) => setPlatform(e.target.value)} style={input}>
            <option value="javascript">Browser</option>
            <option value="node">Node</option>
            <option value="other">Other</option>
          </select>
        </label>
        <button type="submit" disabled={busy} style={{ ...input, cursor: 'pointer', backgroundColor: '#243041' }}>
          {busy ? 'Creating…' : 'Create project'}
        </button>
      </form>
      {error && <p role="alert" style={{ color: '#E5484D', fontSize: '12px', marginTop: '8px' }}>{error}</p>}
      {created && (
        <p style={{ color: '#9FB0C0', fontSize: '12px', marginTop: '12px' }} aria-live="polite">
          Created <strong style={{ color: '#E8EDF2' }}>{created.slug}</strong>. Ingest URL:{' '}
          <code style={{ color: '#E8EDF2', userSelect: 'all' }}>/ingest/{created.key}</code>
        </p>
      )}
    </section>
  );
}
