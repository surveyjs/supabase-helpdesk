import { afterEach, describe, expect, it, vi } from 'vitest';
import { isCronAuthorized } from '@/lib/cron-auth';

const req = (auth?: string) => new Request('http://app/api/cron/x', { headers: auth === undefined ? {} : { Authorization: auth } });

afterEach(() => vi.unstubAllEnvs());

describe('isCronAuthorized', () => {
  it('accepts only the exact Bearer CRON_SECRET', () => {
    vi.stubEnv('CRON_SECRET', 'cron-secret');
    expect(isCronAuthorized(req('Bearer cron-secret'))).toBe(true);
    expect(isCronAuthorized(req('Bearer cron-secreT'))).toBe(false);
    expect(isCronAuthorized(req('cron-secret'))).toBe(false);
    expect(isCronAuthorized(req('Bearer '))).toBe(false);
    expect(isCronAuthorized(req())).toBe(false);
  });

  it('falls back to the service role key when CRON_SECRET is unset', () => {
    vi.stubEnv('CRON_SECRET', undefined as unknown as string);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'srk');
    expect(isCronAuthorized(req('Bearer srk'))).toBe(true);
  });

  it('rejects everything when no secret is configured', () => {
    vi.stubEnv('CRON_SECRET', undefined as unknown as string);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', undefined as unknown as string);
    expect(isCronAuthorized(req('Bearer '))).toBe(false);
    expect(isCronAuthorized(req('Bearer undefined'))).toBe(false);
  });
});
