import { createServerClient } from '@supabase/ssr';
import { type NextRequest, NextResponse } from 'next/server';
import { runtimeConfig } from '@/lib/runtime-config';
import { ticketReturnPath } from '@/lib/auth/ticket-return-path';
import { isPublicTicketBrowsingEnabled, isPublicTicketPath } from '@/lib/tickets/public-browsing';

const AUTH_ROUTES = ['/login', '/signup', '/forgot-password'];

// Routes that are accessible without authentication
const PUBLIC_ROUTES = ['/login', '/signup', '/forgot-password', '/auth/callback'];
// Route prefixes that require authentication
const PROTECTED_PREFIXES = ['/admin', '/agent', '/tickets', '/notification-settings', '/profile', '/reset-password'];

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });
  const { serverSupabaseUrl, anonKey, authCookieName } = runtimeConfig();
  const supabase = createServerClient(
    serverSupabaseUrl,
    anonKey,
    {
      cookieOptions: { name: authCookieName },
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );
  const { data: { user } } = await supabase.auth.getUser();
  const pathname = request.nextUrl.pathname;

  // Redirect authenticated users away from auth pages
  if (user && AUTH_ROUTES.includes(pathname)) {
    const destination = pathname === '/login' ? ticketReturnPath(request.nextUrl.searchParams.get('next')) : undefined;
    const response = NextResponse.redirect(new URL(destination ?? '/', request.url));
    supabaseResponse.cookies.getAll().forEach((cookie) => response.cookies.set(cookie));
    return response;
  }

  // Redirect unauthenticated users away from protected routes
  if (!user) {
    const isPublic = PUBLIC_ROUTES.includes(pathname)
      || pathname.startsWith('/_next/')
      || pathname.startsWith('/api/')
      || /\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js)$/.test(pathname); // static asset files
    const isProtected = PROTECTED_PREFIXES.some((prefix) => pathname.startsWith(prefix))
      || pathname === '/';

    // Public Tickets and public ticket pages open without a session while the
    // admin allows it (req 1.5, 16.10). RLS still hides private tickets.
    const publicTicketPage = isProtected && isPublicTicketPath(pathname)
      && await isPublicTicketBrowsingEnabled(supabase);

    if (!isPublic && isProtected && !publicTicketPage) {
      const loginUrl = new URL('/login', request.url);
      const destination = ticketReturnPath(pathname);
      if (destination) loginUrl.searchParams.set('next', destination);
      return NextResponse.redirect(loginUrl);
    }
  }

  return supabaseResponse;
}
