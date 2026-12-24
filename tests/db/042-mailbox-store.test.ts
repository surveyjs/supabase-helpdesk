import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServiceRoleClient } from '../helpers/supabase';
import { supabaseMailboxStore } from '@/lib/email/inbound/mailbox-state';
import type { MailboxStateStore } from '@/lib/email/inbound/mailbox-state';

// supabaseMailboxStore against the real 021 tables and lease RPCs.
// The dev DB is shared: the state row is restored and test failure rows removed afterwards.

const TEST_UIDVALIDITY = 4_200_000_000 + Math.floor(Math.random() * 1_000_000);

let svc: SupabaseClient;
let store: MailboxStateStore;
let saved: Record<string, unknown> | null = null;

beforeAll(async () => {
  svc = createServiceRoleClient();
  const { data, error } = await svc.from('inbound_mailbox_state').select('*').eq('id', 1).single();
  if (error) throw new Error(error.message);
  saved = data;
  store = supabaseMailboxStore(svc);
});

afterAll(async () => {
  await svc.from('inbound_mailbox_failures').delete().in('uidvalidity', [TEST_UIDVALIDITY, TEST_UIDVALIDITY + 1]);
  if (saved) {
    const { error } = await svc.from('inbound_mailbox_state').update(saved).eq('id', 1);
    if (error) throw new Error(error.message);
  }
});

describe('supabaseMailboxStore (042)', () => {
  it('setStart stores the fingerprint and start, and clears the position and all failure rows', async () => {
    await store.setStart('fp-test', 'now', null);
    expect(await store.setPosition('fp-test', 11, 22)).toBe(true);
    expect(await store.recordFailure('fp-test', TEST_UIDVALIDITY, 9, 'x')).toBe(1);
    await store.setStart('fp-test', 'since', '2026-12-01');
    expect((await store.failures(TEST_UIDVALIDITY)).size).toBe(0);
    const s = await store.read();
    expect(s).toMatchObject({
      fingerprint: 'fp-test', startMode: 'since', startSince: '2026-12-01', uidValidity: null, nextUid: null,
    });

    await store.setStart('fp-test-2', 'now', null);
    expect(await store.read()).toMatchObject({ fingerprint: 'fp-test-2', startMode: 'now', startSince: null });
  });

  it('setPosition stores UIDVALIDITY and next UID only for the current mailbox', async () => {
    expect(await store.setPosition('fp-test-2', TEST_UIDVALIDITY, 345)).toBe(true);
    expect(await store.read()).toMatchObject({ uidValidity: TEST_UIDVALIDITY, nextUid: 345 });

    expect(await store.setPosition('another-mailbox', TEST_UIDVALIDITY, 999)).toBe(false);
    expect(await store.read()).toMatchObject({ fingerprint: 'fp-test-2', nextUid: 345 });
  });

  it('recordCheck ok sets last_success_at; an error keeps the previous one', async () => {
    const ok = new Date('2026-12-20T10:00:00.000Z');
    await store.recordCheck({ at: ok, ok: true, error: null, newCount: 3 });
    let s = await store.read();
    expect(s.lastCheckAt?.toISOString()).toBe(ok.toISOString());
    expect(s.lastSuccessAt?.toISOString()).toBe(ok.toISOString());
    expect(s).toMatchObject({ lastError: null, lastNewCount: 3 });

    const bad = new Date('2026-12-21T10:00:00.000Z');
    await store.recordCheck({ at: bad, ok: false, error: 'Authentication failed', newCount: 0 });
    s = await store.read();
    expect(s.lastCheckAt?.toISOString()).toBe(bad.toISOString());
    expect(s.lastSuccessAt?.toISOString()).toBe(ok.toISOString());
    expect(s).toMatchObject({ lastError: 'Authentication failed', lastNewCount: 0 });

    // An ok run may carry a warning: it is stored and last_success_at still moves.
    const warned = new Date('2026-12-22T10:00:00.000Z');
    await store.recordCheck({ at: warned, ok: true, error: 'renumbered', newCount: 2 });
    s = await store.read();
    expect(s.lastSuccessAt?.toISOString()).toBe(warned.toISOString());
    expect(s.lastError).toBe('renumbered');

    await store.recordCheck({ at: ok, ok: true, error: null, newCount: 1 });
    expect((await store.read()).lastError).toBeNull();
  });

  it('recordFailure counts attempts; failures lists them; clearFailure removes one', async () => {
    const fp = (await store.read()).fingerprint!;
    expect(await store.recordFailure(fp, TEST_UIDVALIDITY, 5, 'first')).toBe(1);
    expect(await store.recordFailure(fp, TEST_UIDVALIDITY, 5, 'second')).toBe(2);
    expect(await store.recordFailure(fp, TEST_UIDVALIDITY, 6, 'other')).toBe(1);
    // A run for a mailbox that is no longer current writes nothing.
    expect(await store.recordFailure('another-mailbox', TEST_UIDVALIDITY, 7, 'stale')).toBeNull();

    const { data } = await svc.from('inbound_mailbox_failures')
      .select('last_error').eq('uidvalidity', TEST_UIDVALIDITY).eq('uid', 5).single();
    expect(data?.last_error).toBe('second');

    expect(await store.failures(TEST_UIDVALIDITY)).toEqual(new Map([[5, 2], [6, 1]]));
    expect((await store.failures(TEST_UIDVALIDITY + 1)).size).toBe(0);

    await store.clearFailure(TEST_UIDVALIDITY, 5);
    expect(await store.failures(TEST_UIDVALIDITY)).toEqual(new Map([[6, 1]]));

    // Re-positioning drops rows of every other UIDVALIDITY.
    expect(await store.recordFailure(fp, TEST_UIDVALIDITY + 1, 1, 'other numbering')).toBe(1);
    await store.dropFailuresExcept(TEST_UIDVALIDITY);
    expect((await store.failures(TEST_UIDVALIDITY + 1)).size).toBe(0);
    expect(await store.failures(TEST_UIDVALIDITY)).toEqual(new Map([[6, 1]]));
  });

  it('tryLease / releaseLease go through the lease RPCs', async () => {
    const a = `store-test-a-${TEST_UIDVALIDITY}`;
    const b = `store-test-b-${TEST_UIDVALIDITY}`;
    expect(await store.tryLease(a, 60)).toBe(true);
    expect(await store.tryLease(b, 60)).toBe(false);
    await store.releaseLease(b); // not the owner: no effect
    expect(await store.tryLease(b, 60)).toBe(false);
    await store.releaseLease(a);
    expect(await store.tryLease(b, 60)).toBe(true);
    await store.releaseLease(b);
  });
});
