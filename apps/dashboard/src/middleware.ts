import { NextResponse, type NextRequest } from 'next/server';
import { jwtVerify } from 'jose';

// Every page and API route requires a session (TechSpec §12). There used to be no sign-in at
// all: most API routes were public, and /api/issues/:id skipped its IDOR check for anonymous
// callers. Project-level access is still checked inside the routes that take a project.
const PUBLIC_PATHS = new Set(['/sign-in', '/api/auth/login', '/api/auth/logout']);
// Artifact uploads authenticate CI by project key inside the route (session as fallback)
const ARTIFACT_UPLOAD = /^\/api\/releases\/[^/]+\/artifacts$/;

async function hasValidSession(req: NextRequest): Promise<boolean> {
  const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  const token = req.cookies.get('fp_session')?.value ?? bearer;
  if (!token || !process.env['JWT_SECRET']) return false;
  try {
    await jwtVerify(token, new TextEncoder().encode(process.env['JWT_SECRET']));
    return true;
  } catch {
    return false;
  }
}

export async function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (PUBLIC_PATHS.has(pathname) || ARTIFACT_UPLOAD.test(pathname) || (await hasValidSession(req))) {
    return NextResponse.next();
  }

  if (pathname.startsWith('/api/')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const signIn = new URL('/sign-in', req.url);
  signIn.searchParams.set('next', pathname + search);
  return NextResponse.redirect(signIn);
}

export const config = {
  matcher: ['/((?!_next/|favicon.ico).*)'],
};
