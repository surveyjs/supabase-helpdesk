import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createAnonClient, createServiceRoleClient } from '../helpers/supabase';

// Migrations 018 (ticket links in notification emails) and 019 (inbound email
// Message-ID claims).

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54321';
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const USER_ID = '00000000-0000-0000-0000-00000000e140';
const USER_EMAIL = 'email-pipeline-user@test.local';
const MSG = `<email-pipeline-${Date.now()}@test.local>`;

// Every event whose email is about one ticket.
const TICKET_EVENTS = [
  'new_post', 'status_changed', 'urgency_changed', 'severity_changed', 'privacy_changed',
  'consolidated_update', 'agent_assigned', 'agent_assigned_to_agent', 'user_reply_to_agent',
  'auto_reopen', 'csat_submitted', 'sla_approaching_first_response', 'sla_approaching_resolution',
  'sla_breached_first_response', 'sla_breached_resolution',
];

let svc: SupabaseClient;
let user: SupabaseClient;

beforeAll(async () => {
  svc = createServiceRoleClient();
  const { error } = await svc.auth.admin.createUser({
    id: USER_ID, email: USER_EMAIL, password: 'Password123', email_confirm: true,
    user_metadata: { display_name: 'EmailPipelineUser' },
  });
  if (error && !error.message.includes('already been registered')) throw new Error(error.message);
  user = createClient(supabaseUrl, anonKey);
  const { error: signInError } = await user.auth.signInWithPassword({ email: USER_EMAIL, password: 'Password123' });
  if (signInError) throw new Error(signInError.message);
});

afterAll(async () => {
  await svc.from('inbound_email_messages').delete().eq('message_id', MSG);
});

describe('notification templates (018)', () => {
  it('every ticket notification ends with a link to the ticket', async () => {
    const { data, error } = await svc
      .from('notification_templates')
      .select('event_type, body')
      .in('event_type', TICKET_EVENTS);
    expect(error).toBeNull();
    expect(data!.map((t) => t.event_type).sort()).toEqual([...TICKET_EVENTS].sort());
    for (const t of data!) {
      expect(t.body, t.event_type).toMatch(/\[View ticket #\{\{ticketId\}\}\]\(\{\{ticketUrl\}\}\)$/);
    }
  });

  it('no template body holds a literal backslash-n', async () => {
    const { data } = await svc.from('notification_templates').select('event_type, body');
    expect(data!.filter((t) => t.body.includes('\\n')).map((t) => t.event_type)).toEqual([]);
  });
});

describe('inbound_email_messages (019)', () => {
  it('a Message-ID can be claimed once', async () => {
    expect((await svc.from('inbound_email_messages').insert({ message_id: MSG })).error).toBeNull();
    const again = await svc.from('inbound_email_messages').insert({ message_id: MSG });
    expect(again.error?.code).toBe('23505');
  });

  it('is closed to anon and signed-in users', async () => {
    for (const client of [createAnonClient(), user]) {
      const { data } = await client.from('inbound_email_messages').select('message_id');
      expect(data ?? []).toEqual([]);
      const { error } = await client.from('inbound_email_messages').insert({ message_id: `${MSG}-x` });
      expect(error).not.toBeNull();
    }
  });
});
