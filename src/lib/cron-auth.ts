import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/**
 * Cron endpoints: `Authorization: Bearer <CRON_SECRET>`, else the service role key (same rule
 * as /api/cron/notifications). Compared in constant time over SHA-256 digests, so neither the
 * secret's content nor its length leaks through timing.
 */
export function isCronAuthorized(request: Request): boolean {
  const expectedKey = process.env.CRON_SECRET ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!expectedKey) return false;
  const given = request.headers.get('Authorization') ?? '';
  return timingSafeEqual(digest(given), digest(`Bearer ${expectedKey}`));
}
