// ─── Authentication Utilities (T5.1) ───
// Argon2id password verification and jose JWT session tokens.

import * as argon2 from 'argon2';
import { SignJWT, jwtVerify } from 'jose';
import { cookies } from 'next/headers';
import { pool } from './db';

// No fallback: the old default was the real secret committed in source, so anyone could
// mint a session cookie. It now comes only from the root .env (loaded by next.config.mjs).
if (!process.env['JWT_SECRET']) throw new Error('JWT_SECRET is required (see .env.example)');
const JWT_SECRET = new TextEncoder().encode(process.env['JWT_SECRET']);

export const COOKIE_NAME = 'fp_session';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
}

export async function createSessionToken(user: SessionUser): Promise<string> {
  return new SignJWT({
    id: user.id,
    email: user.email,
    name: user.name,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(JWT_SECRET);
}

export async function verifySessionToken(token: string): Promise<SessionUser | null> {
  try {
    const { payload } = await jwtVerify(token, JWT_SECRET);
    return {
      id: payload['id'] as string,
      email: payload['email'] as string,
      name: payload['name'] as string,
    };
  } catch {
    return null;
  }
}

export async function getCurrentUser(): Promise<SessionUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;
  if (!token) return null;
  return verifySessionToken(token);
}

export async function authenticate(email: string, passwordPlain: string): Promise<SessionUser | null> {
  const { rows } = await pool.query<{
    id: string;
    email: string;
    name: string;
    password_hash: string;
  }>('SELECT id, email, name, password_hash FROM users WHERE email = $1 LIMIT 1', [email]);

  const user = rows[0];
  if (!user) return null;

  const valid = await argon2.verify(user.password_hash, passwordPlain);
  if (!valid) return null;

  return {
    id: user.id,
    email: user.email,
    name: user.name,
  };
}

export async function hasProjectAccess(userId: string, projectId: string): Promise<boolean> {
  const { rows } = await pool.query(
    `
    SELECT 1 FROM projects p
    LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $1
    WHERE p.id = $2
      AND (p.created_by = $1 OR pm.user_id = $1)
    LIMIT 1;
    `,
    [userId, projectId]
  );
  return rows.length > 0;
}

