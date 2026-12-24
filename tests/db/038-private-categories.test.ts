import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServiceRoleClient } from '../helpers/supabase';

// #142: tickets in a private category are always private (migration 016).

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54321';
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

const AGENT_ID = '00000000-0000-0000-0000-000000000381';
const ADMIN_ID = '00000000-0000-0000-0000-000000000382';
const USER_ID = '00000000-0000-0000-0000-000000000383';
const SUFFIX = `${Date.now()}`;

let svc: SupabaseClient;
let agent: SupabaseClient;
let admin: SupabaseClient;
let typeId: string;
let privateCat: string;
let publicCat: string;
let laterCat: string;
const ticketIds: number[] = [];

async function ensureUser(id: string, email: string, role: 'agent' | 'admin' | 'user') {
  const { error } = await svc.auth.admin.createUser({
    id, email, password: 'Password123', email_confirm: true, user_metadata: { display_name: email },
  });
  if (error && !error.message.includes('already been registered')) throw new Error(error.message);
  await svc.from('profiles').update({ role }).eq('id', id);
}

async function signIn(email: string) {
  const c = createClient(supabaseUrl, anonKey);
  const { error } = await c.auth.signInWithPassword({ email, password: 'Password123' });
  if (error) throw new Error(error.message);
  return c;
}

async function newCategory(name: string, isPrivate: boolean) {
  const { data, error } = await svc
    .from('categories')
    .insert({ name: `${name} ${SUFFIX}`, is_private: isPrivate })
    .select('id')
    .single();
  if (error) throw new Error(error.message);
  return data!.id as string;
}

async function newTicket(fields: Record<string, unknown>) {
  const { data, error } = await svc
    .from('tickets')
    .insert({ title: 'Private category', slug: 'private-category', creator_id: USER_ID, type_id: typeId, ...fields })
    .select('id, is_private, updated_at')
    .single();
  if (error) throw new Error(error.message);
  ticketIds.push(data!.id);
  return data as { id: number; is_private: boolean; updated_at: string };
}

async function ticket(id: number) {
  const { data } = await svc.from('tickets').select('is_private, updated_at').eq('id', id).single();
  return data as { is_private: boolean; updated_at: string };
}

async function privacyLog(id: number) {
  const { data } = await svc
    .from('activity_log')
    .select('actor_id, details')
    .eq('ticket_id', id)
    .eq('action', 'privacy_changed');
  return data ?? [];
}

beforeAll(async () => {
  svc = createServiceRoleClient();
  await ensureUser(AGENT_ID, 'agent38@test.com', 'agent');
  await ensureUser(ADMIN_ID, 'admin38@test.com', 'admin');
  await ensureUser(USER_ID, 'user38@test.com', 'user');
  const { data: type } = await svc.from('ticket_types').select('id').limit(1).single();
  typeId = type!.id;
  agent = await signIn('agent38@test.com');
  admin = await signIn('admin38@test.com');
  privateCat = await newCategory('Private38', true);
  publicCat = await newCategory('Public38', false);
  laterCat = await newCategory('Later38', false);
});

afterAll(async () => {
  if (ticketIds.length) {
    await svc.from('activity_log').delete().in('ticket_id', ticketIds);
    await svc.from('sla_timers').delete().in('ticket_id', ticketIds);
    await svc.from('tickets').delete().in('id', ticketIds);
  }
  await svc.from('categories').delete().in('id', [privateCat, publicCat, laterCat].filter(Boolean));
});

describe('private categories (#142)', () => {
  it('a new ticket in a private category is private', async () => {
    const t = await newTicket({ category_id: privateCat, is_private: false });
    expect(t.is_private).toBe(true);
    const p = await newTicket({ category_id: publicCat, is_private: false });
    expect(p.is_private).toBe(false);
  });

  it('moving a public ticket into a private category makes it private, logged as the mover', async () => {
    const t = await newTicket({ category_id: publicCat, is_private: false });
    const { error } = await agent.from('tickets').update({ category_id: privateCat }).eq('id', t.id);
    expect(error).toBeNull();
    expect((await ticket(t.id)).is_private).toBe(true);
    expect(await privacyLog(t.id)).toEqual([
      { actor_id: AGENT_ID, details: { from: false, to: true, reason: 'private_category' } },
    ]);
  });

  it('a ticket in a private category cannot be made public', async () => {
    const t = await newTicket({ category_id: privateCat });
    const { error } = await agent.from('tickets').update({ is_private: false }).eq('id', t.id);
    expect(error?.message).toMatch(/private category/);
    expect((await ticket(t.id)).is_private).toBe(true);
  });

  it('a ticket moved out of a private category stays private, and can then be made public', async () => {
    const t = await newTicket({ category_id: privateCat });
    await agent.from('tickets').update({ category_id: publicCat }).eq('id', t.id);
    expect((await ticket(t.id)).is_private).toBe(true);
    const { error } = await agent.from('tickets').update({ is_private: false }).eq('id', t.id);
    expect(error).toBeNull();
    expect((await ticket(t.id)).is_private).toBe(false);
  });

  it('marking a category private makes its public tickets private, keeping their Updated time', async () => {
    const t = await newTicket({ category_id: laterCat, is_private: false });
    const before = await ticket(t.id);
    const { error } = await admin.from('categories').update({ is_private: true }).eq('id', laterCat);
    expect(error).toBeNull();
    const after = await ticket(t.id);
    expect(after.is_private).toBe(true);
    expect(after.updated_at).toBe(before.updated_at);
    expect(await privacyLog(t.id)).toEqual([
      { actor_id: ADMIN_ID, details: { from: false, to: true, reason: 'private_category' } },
    ]);

    // Ordinary edits still move Updated.
    await agent.from('tickets').update({ urgency: 'high' }).eq('id', t.id);
    expect((await ticket(t.id)).updated_at).not.toBe(before.updated_at);
  });

  it('only admins can mark a category private', async () => {
    const { data } = await agent.from('categories').update({ is_private: false }).eq('id', privateCat).select('id');
    expect(data ?? []).toEqual([]);
    const { data: cat } = await svc.from('categories').select('is_private').eq('id', privateCat).single();
    expect(cat!.is_private).toBe(true);
  });
});
