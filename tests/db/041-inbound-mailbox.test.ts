import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createAnonClient, createServiceRoleClient } from '../helpers/supabase';

// Migration 021: inbound mailbox state, IMAP settings, SMTP password in Vault.

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54321';
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const USER_ID = '00000000-0000-0000-0000-00000000e141';
const USER_EMAIL = 'inbound-mailbox-user@test.local';
const REF = `<mailbox-ref-${Date.now()}@test.local>`;

let svc: SupabaseClient;
let user: SupabaseClient;
let ticketId: number | null = null;

async function setting(key: string) {
  const { data } = await svc.from('app_settings').select('value').eq('key', key).maybeSingle();
  return data?.value;
}

beforeAll(async () => {
  svc = createServiceRoleClient();
  const { error } = await svc.auth.admin.createUser({
    id: USER_ID, email: USER_EMAIL, password: 'Password123', email_confirm: true,
    user_metadata: { display_name: 'InboundMailboxUser' },
  });
  if (error && !error.message.includes('already been registered')) throw new Error(error.message);
  user = createClient(supabaseUrl, anonKey);
  const { error: signInError } = await user.auth.signInWithPassword({ email: USER_EMAIL, password: 'Password123' });
  if (signInError) throw new Error(signInError.message);
});

afterAll(async () => {
  if (ticketId) await svc.from('tickets').delete().eq('id', ticketId);
  await svc.rpc('inbound_mailbox_release_lease', { p_owner: 'a' });
  await svc.rpc('inbound_mailbox_release_lease', { p_owner: 'b' });
});

describe('inbound mailbox (021)', () => {
  it('inbound_email_mode exists and is off, imap or webhook', async () => {
    expect(['off', 'imap', 'webhook']).toContain(await setting('inbound_email_mode'));
  });

  it('inbound_email_enabled row is gone', async () => {
    expect(await setting('inbound_email_enabled')).toBeUndefined();
  });

  it('imap defaults are seeded', async () => {
    expect(await setting('imap_port')).toBe('993');
    expect(await setting('imap_folder')).toBe('INBOX');
    expect(await setting('imap_processed_folder')).toBe('HelpDesk/Processed');
    expect(await setting('imap_skipped_folder')).toBe('HelpDesk/Skipped');
    expect(await setting('imap_fetch_mode')).toBe('poll');
    expect(await setting('imap_poll_seconds')).toBe('60');
  });

  it('there is no trusted Authentication-Results server setting (mail never gives staff rights)', async () => {
    expect(await setting('imap_authserv_id')).toBeUndefined();
  });

  it('email_config.smtp_password column is empty', async () => {
    const { data, error } = await svc.from('email_config').select('smtp_password');
    expect(error).toBeNull();
    for (const row of data!) expect(row.smtp_password).toBe('');
  });

  it('lease is exclusive', async () => {
    const [a, b] = await Promise.all([
      svc.rpc('inbound_mailbox_try_lease', { p_owner: 'a', p_seconds: 120 }),
      svc.rpc('inbound_mailbox_try_lease', { p_owner: 'b', p_seconds: 120 }),
    ]);
    expect(a.error).toBeNull();
    expect(b.error).toBeNull();
    expect([a.data, b.data].filter((v) => v === true)).toHaveLength(1);

    const holder = a.data === true ? 'a' : 'b';
    const other = holder === 'a' ? 'b' : 'a';
    await svc.rpc('inbound_mailbox_release_lease', { p_owner: holder });
    const next = await svc.rpc('inbound_mailbox_try_lease', { p_owner: other, p_seconds: 120 });
    expect(next.data).toBe(true);
    await svc.rpc('inbound_mailbox_release_lease', { p_owner: other });
  });

  it('regular users and anon cannot read the mailbox tables', async () => {
    for (const client of [user, createAnonClient()]) {
      for (const table of ['inbound_mailbox_state', 'inbound_mailbox_failures', 'ticket_email_references']) {
        const { data, error } = await client.from(table).select('*');
        expect(error !== null || (data ?? []).length === 0, table).toBe(true);
      }
    }
    const { error } = await user.rpc('inbound_mailbox_try_lease', { p_owner: 'x', p_seconds: 1 });
    expect(error).not.toBeNull();

    const anon = createAnonClient();
    const t = await anon.rpc('inbound_mailbox_try_lease', { p_owner: 'x', p_seconds: 1 });
    expect(t.error).not.toBeNull();
    const r = await anon.rpc('inbound_mailbox_release_lease', { p_owner: 'x' });
    expect(r.error).not.toBeNull();
    const r2 = await user.rpc('inbound_mailbox_release_lease', { p_owner: 'x' });
    expect(r2.error).not.toBeNull();
  });

  it('ticket_email_references rows cascade with their ticket', async () => {
    const { data: type } = await svc.from('ticket_types').select('id').limit(1).single();
    const { data: ticket, error } = await svc
      .from('tickets')
      .insert({ title: 'Mailbox ref', slug: `mailbox-ref-${Date.now()}`, creator_id: USER_ID, type_id: type!.id })
      .select('id')
      .single();
    expect(error).toBeNull();
    ticketId = ticket!.id;
    const ins = await svc.from('ticket_email_references').insert({ message_id: REF, ticket_id: ticketId });
    expect(ins.error).toBeNull();
    await svc.from('tickets').delete().eq('id', ticketId!);
    ticketId = null;
    const { data } = await svc.from('ticket_email_references').select('message_id').eq('message_id', REF);
    expect(data).toHaveLength(0);
  });
});
