'use client';

// ─── Navbar Component (Design §7.1) ───
// 48px tall shell header: Project switcher, tab navigation, user badge.

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Glyph } from './Glyph';

interface NavbarProps {
  currentProject: string;
  onProjectChange?: (slug: string) => void;
  userEmail?: string;
}

export function Navbar({
  currentProject = 'acme-web',
  onProjectChange,
  userEmail = 'you@fingerprint.test',
}: NavbarProps) {
  const pathname = usePathname();
  const [projects, setProjects] = useState<{ slug: string; platform: string }[]>([]);
  useEffect(() => {
    fetch('/api/projects')
      .then((r) => (r.ok ? r.json() : { projects: [] }))
      .then((d) => setProjects(d.projects))
      .catch(() => setProjects([]));
  }, []);

  const navItems = [
    { label: 'Issues', href: '/' },
    { label: 'Status', href: '/status' },
    { label: 'Flood Lab', href: '/flood' },
    { label: 'Settings', href: '/settings' },
  ];

  return (
    <header
      style={{
        height: '48px',
        backgroundColor: '#131A24', // --color-case
        borderBottom: '1px solid #2A3746', // --color-graticule
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0 16px',
        position: 'sticky',
        top: 0,
        zIndex: 50,
      }}
    >
      {/* Brand & Project Switcher */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
        <Link
          href="/"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            color: '#E8EDF2',
            fontWeight: 700,
            fontSize: '15px',
          }}
        >
          <Glyph hash="fingerprint" level="error" size={18} />
          <span>Fingerprint</span>
        </Link>

        {/* Project Switcher Select */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            backgroundColor: '#1B2430',
            border: '1px solid #35455A',
            borderRadius: '3px',
            padding: '2px 8px',
          }}
        >
          <span style={{ fontSize: '11px', color: '#64788C', marginRight: '6px' }}>
            PROJECT:
          </span>
          <select
            aria-label="Project"
            value={currentProject}
            onChange={(e) => onProjectChange?.(e.target.value)}
            style={{
              color: '#E8EDF2',
              fontWeight: 500,
              fontSize: '13px',
              backgroundColor: 'transparent',
              border: 'none',
              cursor: 'pointer',
            }}
          >
            {/* Until the list loads, keep the current project selectable */}
            {(projects.length ? projects : [{ slug: currentProject, platform: '' }]).map((p) => (
              <option key={p.slug} value={p.slug} style={{ background: '#1B2430' }}>
                {p.slug}{p.platform ? ` (${p.platform})` : ''}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Primary Navigation */}
      <nav style={{ display: 'flex', alignItems: 'center', gap: '6px', height: '100%' }}>
        {navItems.map((item) => {
          const isActive =
            item.href === '/'
              ? pathname === '/'
              : pathname.startsWith(item.href);

          return (
            <Link
              key={item.href}
              href={item.href}
              style={{
                height: '32px',
                display: 'inline-flex',
                alignItems: 'center',
                padding: '0 12px',
                borderRadius: '3px',
                fontSize: '13px',
                fontWeight: isActive ? 600 : 500,
                color: isActive ? '#E8EDF2' : '#9FB0C0',
                backgroundColor: isActive ? '#222D3B' : 'transparent',
                border: isActive ? '1px solid #35455A' : '1px solid transparent',
                transition: 'background-color 0.15s, color 0.15s',
              }}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>

      {/* User menu badge */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            fontSize: '12px',
            color: '#9FB0C0',
          }}
        >
          <div
            style={{
              width: '8px',
              height: '8px',
              borderRadius: '50%',
              backgroundColor: '#3FA98A', // --health-ok
            }}
          />
          <span style={{ fontFamily: 'var(--font-mono)' }}>{userEmail}</span>
        </div>
      </div>
    </header>
  );
}
