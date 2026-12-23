import type { SupabaseClient } from '@supabase/supabase-js';
import { createServiceRoleClient } from '@/lib/supabase/server';

export type MailboxState = {
  fingerprint: string | null; uidValidity: number | null; nextUid: number | null;
  startMode: 'now' | 'since'; startSince: string | null;           // 'YYYY-MM-DD'
  lastCheckAt: Date | null; lastSuccessAt: Date | null; lastError: string | null; lastNewCount: number | null;
};

export interface MailboxStateStore {
  read(): Promise<MailboxState>;
  tryLease(owner: string, seconds: number): Promise<boolean>;
  releaseLease(owner: string): Promise<void>;
  /** Stores the mailbox and its start choice; clears uidValidity/nextUid. */
  setStart(fingerprint: string, startMode: 'now' | 'since', startSince: string | null): Promise<void>;
  setPosition(uidValidity: number, nextUid: number): Promise<void>;
  /**
   * ok → also lastSuccessAt; a failed check keeps the previous lastSuccessAt.
   * `error` is stored as lastError either way (an ok run may carry a warning).
   */
  recordCheck(r: { at: Date; ok: boolean; error: string | null; newCount: number }): Promise<void>;
  /** uid → attempts */
  failures(uidValidity: number): Promise<Map<number, number>>;
  /** Returns the new number of attempts. */
  recordFailure(uidValidity: number, uid: number, error: string): Promise<number>;
  clearFailure(uidValidity: number, uid: number): Promise<void>;
}

type StateRow = {
  config_fingerprint: string | null; uidvalidity: number | string | null; next_uid: number | string | null;
  start_mode: string | null; start_since: string | null;
  last_check_at: string | null; last_success_at: string | null; last_error: string | null; last_new_count: number | null;
};

const num = (v: number | string | null) => (v === null || v === undefined ? null : Number(v));
const date = (v: string | null) => (v ? new Date(v) : null);

function fail(what: string, error: { message: string }): never {
  throw new Error(`Mailbox state ${what} failed: ${error.message}`);
}

/** Service-role store over inbound_mailbox_state / inbound_mailbox_failures (020); lease via its RPCs. */
export function supabaseMailboxStore(client: SupabaseClient = createServiceRoleClient()): MailboxStateStore {
  const updateState = async (what: string, values: Record<string, unknown>) => {
    const { error } = await client.from('inbound_mailbox_state').update(values).eq('id', 1);
    if (error) fail(what, error);
  };

  return {
    async read() {
      const { data, error } = await client.from('inbound_mailbox_state').select('*').eq('id', 1).single();
      if (error) fail('read', error);
      const r = data as StateRow;
      return {
        fingerprint: r.config_fingerprint,
        uidValidity: num(r.uidvalidity),
        nextUid: num(r.next_uid),
        startMode: r.start_mode === 'since' ? 'since' : 'now',
        startSince: r.start_since,
        lastCheckAt: date(r.last_check_at),
        lastSuccessAt: date(r.last_success_at),
        lastError: r.last_error,
        lastNewCount: r.last_new_count,
      };
    },

    async tryLease(owner, seconds) {
      const { data, error } = await client.rpc('inbound_mailbox_try_lease', { p_owner: owner, p_seconds: seconds });
      if (error) fail('lease', error);
      return data === true;
    },

    async releaseLease(owner) {
      const { error } = await client.rpc('inbound_mailbox_release_lease', { p_owner: owner });
      if (error) fail('lease release', error);
    },

    async setStart(fingerprint, startMode, startSince) {
      await updateState('start', {
        config_fingerprint: fingerprint, start_mode: startMode, start_since: startSince,
        uidvalidity: null, next_uid: null,
      });
    },

    async setPosition(uidValidity, nextUid) {
      await updateState('position', { uidvalidity: uidValidity, next_uid: nextUid });
    },

    async recordCheck(r) {
      await updateState('check', {
        last_check_at: r.at.toISOString(),
        last_error: r.error,
        last_new_count: r.newCount,
        ...(r.ok ? { last_success_at: r.at.toISOString() } : {}),
      });
    },

    async failures(uidValidity) {
      const { data, error } = await client
        .from('inbound_mailbox_failures').select('uid, attempts').eq('uidvalidity', uidValidity);
      if (error) fail('failures read', error);
      return new Map((data ?? []).map((r) => [Number(r.uid), Number(r.attempts)]));
    },

    // Read-then-write is safe: only the lease holder writes failure rows.
    async recordFailure(uidValidity, uid, message) {
      const { data, error } = await client
        .from('inbound_mailbox_failures').select('attempts')
        .eq('uidvalidity', uidValidity).eq('uid', uid).maybeSingle();
      if (error) fail('failure read', error);
      const attempts = Number(data?.attempts ?? 0) + 1;
      const { error: upsertError } = await client.from('inbound_mailbox_failures').upsert({
        uidvalidity: uidValidity, uid, attempts, last_error: message, updated_at: new Date().toISOString(),
      });
      if (upsertError) fail('failure write', upsertError);
      return attempts;
    },

    async clearFailure(uidValidity, uid) {
      const { error } = await client
        .from('inbound_mailbox_failures').delete().eq('uidvalidity', uidValidity).eq('uid', uid);
      if (error) fail('failure clear', error);
    },
  };
}
