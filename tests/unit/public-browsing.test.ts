import { describe, it, expect } from 'vitest';
import { isPublicTicketPath, isPublicTicketBrowsingEnabled, loginHref } from '@/lib/tickets/public-browsing';
import type { SupabaseClient } from '@supabase/supabase-js';

describe('isPublicTicketPath', () => {
  it.each([
    '/tickets/public',
    '/tickets/public/',
    '/tickets/42/some-title',
    '/tickets/42/redirect',
    '/tickets/7/a/',
  ])('allows %s', (path) => {
    expect(isPublicTicketPath(path)).toBe(true);
  });

  it.each([
    '/tickets',
    '/tickets/',
    '/tickets/new',
    '/tickets/42',
    '/tickets/0/slug',
    '/tickets/abc/slug',
    '/tickets/42/slug/edit',
    '/tickets/public/extra',
    '/agent',
    '/admin/privacy',
  ])('keeps %s behind login', (path) => {
    expect(isPublicTicketPath(path)).toBe(false);
  });
});

describe('isPublicTicketBrowsingEnabled', () => {
  const client = (result: { data: unknown; error: unknown }) =>
    ({ rpc: async () => result }) as unknown as SupabaseClient;

  it('is on only when the RPC returns true', async () => {
    expect(await isPublicTicketBrowsingEnabled(client({ data: true, error: null }))).toBe(true);
    expect(await isPublicTicketBrowsingEnabled(client({ data: false, error: null }))).toBe(false);
  });

  it('fails closed on errors (for example before migration 017)', async () => {
    expect(await isPublicTicketBrowsingEnabled(client({ data: null, error: { code: 'PGRST202' } }))).toBe(false);
  });
});

describe('loginHref', () => {
  it('returns to the ticket after login', () => {
    expect(loginHref('/tickets/42/some-title')).toBe('/login?next=%2Ftickets%2F42%2Fsome-title');
  });

  it('is plain /login without a path', () => {
    expect(loginHref()).toBe('/login');
  });
});
