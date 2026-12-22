import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * "Allow public access for unauthenticated visitors" (req 1.5, 16.10).
 *
 * While the setting is on, visitors who are not signed in can open the Public
 * Tickets list and the page of any public ticket. Every other ticket route
 * still needs a session. The database enforces the same rule for the anon
 * role (migration 017), so these pages read through the visitor's own client.
 */

/** Pages a visitor who is not signed in may open while the setting is on. */
export function isPublicTicketPath(pathname: string): boolean {
  return /^\/tickets\/public\/?$/.test(pathname)
    || /^\/tickets\/[1-9]\d*\/[^/]+\/?$/.test(pathname);
}

/**
 * Reads the setting through public_ticket_browsing_enabled(), which the anon
 * key may call. Fails closed: any error counts as off.
 */
export async function isPublicTicketBrowsingEnabled(supabase: SupabaseClient): Promise<boolean> {
  const { data, error } = await supabase.rpc('public_ticket_browsing_enabled');
  return !error && data === true;
}

/** Login link that brings the visitor back to `path` (a ticket page) afterwards. */
export function loginHref(path?: string): string {
  return path ? `/login?next=${encodeURIComponent(path)}` : '/login';
}
