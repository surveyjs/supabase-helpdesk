import type { SupabaseClient } from '@supabase/supabase-js';
import { EXTERNAL_PROVIDER_ID } from '@/lib/auth/external-provider';

export function oauthCallbackUrl(returnTo?: string): string {
  const callback = new URL('/auth/callback', window.location.origin);
  if (returnTo) callback.searchParams.set('next', returnTo);
  return callback.toString();
}

/**
 * Starts the OAuth flow with the `custom:external` provider registered in
 * Supabase Auth. On success the browser navigates away; an error is only
 * returned for failures before the redirect (e.g. provider disabled).
 */
export async function signInWithExternalProvider(supabase: SupabaseClient, returnTo?: string): Promise<{ error?: string }> {
  const { error } = await supabase.auth.signInWithOAuth({
    provider: EXTERNAL_PROVIDER_ID,
    options: { redirectTo: oauthCallbackUrl(returnTo) },
  });
  return error ? { error: error.message } : {};
}
