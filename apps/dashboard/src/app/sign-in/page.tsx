'use client';

import React, { useState } from 'react';

// Inline styles, like the rest of the dashboard: Tailwind isn't installed, so the utility classes
// this page used rendered as an unstyled form.
const input: React.CSSProperties = {
  width: '100%', padding: '8px 12px', background: 'var(--color-well)', border: '1px solid var(--color-edge)',
  borderRadius: 'var(--radius-hw)', fontSize: '14px', color: 'var(--color-read)',
};
const label: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', color: 'var(--color-read-2)' };

export default function SignInPage() {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))),
    }).catch(() => null);
    if (!res?.ok) {
      const data = await res?.json().catch(() => null);
      setError(data?.error ?? 'Could not sign in. Try again.');
      setPending(false);
      return;
    }
    // Same-origin paths only, so ?next= cannot redirect off-site
    const next = new URLSearchParams(window.location.search).get('next');
    window.location.assign(next && /^\/(?![/\\])/.test(next) ? next : '/');
  }

  return (
    <main style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 16px' }}>
      <form
        onSubmit={handleSubmit}
        style={{ width: '100%', maxWidth: '24rem', padding: '24px', background: 'var(--color-panel)', border: '1px solid var(--color-edge)', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '16px' }}
      >
        <h1 style={{ fontSize: '18px', fontWeight: 600, color: 'var(--color-read)' }}>Sign in to Fingerprint</h1>
        {error && (
          <p role="alert" style={{ fontSize: '14px', color: 'var(--level-error)' }}>
            {error}
          </p>
        )}
        <label style={label}>
          Email
          <input name="email" type="email" required autoComplete="email" style={input} />
        </label>
        <label style={label}>
          Password
          <input name="password" type="password" required autoComplete="current-password" style={input} />
        </label>
        <button
          type="submit"
          disabled={pending}
          // Dark text on the probe blue: white on it is ~3:1, under the 4.5:1 text minimum
          style={{ padding: '8px 0', borderRadius: 'var(--radius-hw)', background: 'var(--color-probe)', color: 'var(--color-well)', fontSize: '14px', fontWeight: 600, border: 'none', cursor: pending ? 'wait' : 'pointer', opacity: pending ? 0.6 : 1 }}
        >
          {pending ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </main>
  );
}
