import { describe, it, expect } from 'vitest';
import { normalizeMessage } from '../src/normalize.js';

describe('normalizeMessage', () => {
  // ─── URLs ───
  it('replaces URLs, keeping host only', () => {
    expect(normalizeMessage('Failed to fetch https://api.example.com/v1/users/4821?x=1'))
      .toBe('Failed to fetch <url:api.example.com>');
  });

  it('replaces multiple URLs', () => {
    expect(normalizeMessage('Redirect from https://a.com/x to https://b.com/y'))
      .toBe('Redirect from <url:a.com> to <url:b.com>');
  });

  it('replaces http URLs', () => {
    // Port number in the host gets normalised too — this is correct:
    // it means the same error on :3000 and :8080 groups together
    expect(normalizeMessage('GET http://localhost:3000/api/data failed'))
      .toBe('GET <url:localhost:<num>> failed');
  });

  // ─── File paths ───
  it('replaces Unix file paths', () => {
    expect(normalizeMessage("ENOENT: no such file or directory, open '/tmp/a1b2c3.json'"))
      .toBe("ENOENT: no such file or directory, open <str>");
  });

  // ─── Emails ───
  it('replaces email addresses', () => {
    expect(normalizeMessage('User admin@company.com not found'))
      .toBe('User <email> not found');
  });

  // ─── UUIDs ───
  it('replaces UUIDs', () => {
    expect(normalizeMessage('Session 3f2a1b4c-5d6e-7f8a-9b0c-1d2e3f4a5b6c expired'))
      .toBe('Session <uuid> expired');
  });

  // ─── Hex strings ───
  it('replaces long hex strings (≥8 chars)', () => {
    expect(normalizeMessage('Hash mismatch: expected a1b2c3d4e5f6'))
      .toBe('Hash mismatch: expected <hex>');
  });

  it('does not replace short hex-like strings (<8 chars)', () => {
    expect(normalizeMessage('Error in abc'))
      .toBe('Error in abc');
  });

  // ─── IP addresses ───
  it('replaces IP addresses', () => {
    expect(normalizeMessage('Connection refused to 192.168.1.100'))
      .toBe('Connection refused to <ip>');
  });

  // ─── Numbers ───
  it('replaces integers', () => {
    expect(normalizeMessage('User 4821 not found'))
      .toBe('User <num> not found');
  });

  it('replaces decimal numbers', () => {
    expect(normalizeMessage('Timeout after 30.5 seconds'))
      .toBe('Timeout after <num> seconds');
  });

  it('replaces millisecond suffix', () => {
    expect(normalizeMessage('Timeout after 30000ms'))
      .toBe('Timeout after <num>ms');
  });

  // ─── Quoted strings ───
  it("replaces single-quoted strings", () => {
    expect(normalizeMessage("Cannot find module 'express'"))
      .toBe('Cannot find module <str>');
  });

  it('replaces double-quoted strings', () => {
    expect(normalizeMessage('Expected key "userId" in response'))
      .toBe('Expected key <str> in response');
  });

  // ─── Multiple replacements in one message ───
  it('handles a complex real-world message', () => {
    expect(normalizeMessage('User 9107 not found'))
      .toBe('User <num> not found');
  });

  it('normalizes two messages about different users identically', () => {
    const a = normalizeMessage('User 4821 not found');
    const b = normalizeMessage('User 9107 not found');
    expect(a).toBe(b);
  });

  it('handles URL + number combo', () => {
    expect(normalizeMessage('GET https://api.example.com/users/123 returned 404'))
      .toBe('GET <url:api.example.com> returned <num>');
  });

  // ─── Whitespace ───
  it('collapses multiple spaces', () => {
    expect(normalizeMessage('Error   occurred    here'))
      .toBe('Error occurred here');
  });

  it('trims trailing whitespace', () => {
    expect(normalizeMessage('  Error occurred  '))
      .toBe('Error occurred');
  });

  // ─── Edge cases ───
  it('returns empty string for null', () => {
    expect(normalizeMessage(null)).toBe('');
  });

  it('returns empty string for undefined', () => {
    expect(normalizeMessage(undefined)).toBe('');
  });

  it('returns empty string for empty string', () => {
    expect(normalizeMessage('')).toBe('');
  });

  it('caps result at 200 characters', () => {
    const longMsg = 'A'.repeat(300);
    expect(normalizeMessage(longMsg).length).toBe(200);
  });

  // ─── The three tricky ones from TechSpec §7.2 ───
  it('TechSpec tricky 1: URL with path and query', () => {
    expect(normalizeMessage('Failed to fetch https://api.example.com/v1/users/4821?x=1'))
      .toBe('Failed to fetch <url:api.example.com>');
  });

  it('TechSpec tricky 2: milliseconds', () => {
    expect(normalizeMessage('Timeout after 30000ms'))
      .toBe('Timeout after <num>ms');
  });

  it('TechSpec tricky 3: ENOENT with path', () => {
    expect(normalizeMessage("ENOENT: no such file or directory, open '/tmp/a1b2c3.json'"))
      .toBe('ENOENT: no such file or directory, open <str>');
  });
});
