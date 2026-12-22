import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createAnonClient, createServiceRoleClient } from '../helpers/supabase';

// "Allow public access for unauthenticated visitors" (req 16.10, migration 017):
// the anon role reads public tickets, their public posts, the files on those
// posts and the non-private categories only while the setting is on.

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54321';
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

const USER_ID = '00000000-0000-0000-0000-000000000391';
const AGENT_ID = '00000000-0000-0000-0000-000000000392';
const SUFFIX = `${Date.now()}`;
const SETTING = 'allow_public_ticket_browsing';

let svc: SupabaseClient;
let anon: SupabaseClient;
let user: SupabaseClient;
let originalSetting: string | null = null;
let typeId: string;

let publicTicket: number;
let privateTicket: number;
let publicCat: string;
let privateCat: string;
let publicPost: string;
let privatePost: string;
let notePost: string;
let draftPost: string;
let privateTicketPost: string;
let publicFile: { id: string; path: string };
let privatePostFile: { id: string; path: string };
let deletedFile: { id: string; path: string };
let privateTicketFile: { id: string; path: string };
const storagePaths: string[] = [];

async function ensureUser(id: string, email: string, role: 'agent' | 'user') {
  const { error } = await svc.auth.admin.createUser({
    id, email, password: 'Password123', email_confirm: true, user_metadata: { display_name: email },
  });
  if (error && !error.message.includes('already been registered')) throw new Error(error.message);
  await svc.from('profiles').update({ role }).eq('id', id);
}

async function setBrowsing(on: boolean) {
  const { error } = await svc
    .from('app_settings')
    .upsert({ key: SETTING, value: on ? 'true' : 'false' }, { onConflict: 'key' });
  if (error) throw new Error(error.message);
}

async function newTicket(title: string, isPrivate: boolean, categoryId: string | null) {
  const { data, error } = await svc
    .from('tickets')
    .insert({ title, slug: 'public-browsing', creator_id: USER_ID, type_id: typeId, is_private: isPrivate, category_id: categoryId })
    .select('id')
    .single();
  if (error) throw new Error(error.message);
  return data!.id as number;
}

async function newPost(ticketId: number, fields: Record<string, unknown>) {
  const { data, error } = await svc
    .from('posts')
    .insert({ ticket_id: ticketId, author_id: USER_ID, body: 'Public browsing test', post_type: 'post', ...fields })
    .select('id')
    .single();
  if (error) throw new Error(error.message);
  return data!.id as string;
}

async function newFile(postId: string, name: string, deleted = false) {
  const path = `tests/public-browsing-${SUFFIX}/${name}`;
  const { error: upErr } = await svc.storage
    .from('attachments')
    .upload(path, new Blob(['hello'], { type: 'text/plain' }), { contentType: 'text/plain' });
  if (upErr) throw new Error(upErr.message);
  storagePaths.push(path);
  const { data, error } = await svc
    .from('attachments')
    .insert({
      post_id: postId,
      uploader_id: USER_ID,
      storage_path: path,
      original_filename: name,
      file_size: 5,
      mime_type: 'text/plain',
      ...(deleted ? { deleted_at: new Date().toISOString(), deleted_by: AGENT_ID } : {}),
    })
    .select('id')
    .single();
  if (error) throw new Error(error.message);
  return { id: data!.id as string, path };
}

async function anonTicketIds() {
  const { data, error } = await anon.from('tickets').select('id').in('id', [publicTicket, privateTicket]);
  expect(error).toBeNull();
  return (data ?? []).map((t) => t.id).sort();
}

async function anonPostIds() {
  const { data, error } = await anon
    .from('posts')
    .select('id')
    .in('ticket_id', [publicTicket, privateTicket]);
  expect(error).toBeNull();
  return (data ?? []).map((p) => p.id).sort();
}

async function anonFileIds() {
  const { data, error } = await anon
    .from('attachments')
    .select('id')
    .in('id', [publicFile.id, privatePostFile.id, deletedFile.id, privateTicketFile.id]);
  expect(error).toBeNull();
  return (data ?? []).map((a) => a.id).sort();
}

async function anonCategoryIds() {
  const { data, error } = await anon.from('categories').select('id').in('id', [publicCat, privateCat]);
  expect(error).toBeNull();
  return (data ?? []).map((c) => c.id).sort();
}

async function anonCanSign(path: string) {
  const { data } = await anon.storage.from('attachments').createSignedUrl(path, 60);
  return Boolean(data?.signedUrl);
}

beforeAll(async () => {
  svc = createServiceRoleClient();
  anon = createAnonClient();
  await ensureUser(USER_ID, 'user39@test.com', 'user');
  await ensureUser(AGENT_ID, 'agent39@test.com', 'agent');
  user = createClient(supabaseUrl, anonKey);
  const { error: signInErr } = await user.auth.signInWithPassword({ email: 'user39@test.com', password: 'Password123' });
  if (signInErr) throw new Error(signInErr.message);

  const { data: type } = await svc.from('ticket_types').select('id').limit(1).single();
  typeId = type!.id;

  const { data: setting } = await svc.from('app_settings').select('value').eq('key', SETTING).maybeSingle();
  originalSetting = setting?.value ?? null;

  const { data: cats, error: catErr } = await svc
    .from('categories')
    .insert([
      { name: `Browsing public ${SUFFIX}`, is_private: false },
      { name: `Browsing private ${SUFFIX}`, is_private: true },
    ])
    .select('id, is_private');
  if (catErr) throw new Error(catErr.message);
  publicCat = cats!.find((c) => !c.is_private)!.id;
  privateCat = cats!.find((c) => c.is_private)!.id;

  publicTicket = await newTicket(`Public browsing ${SUFFIX}`, false, publicCat);
  privateTicket = await newTicket(`Private browsing ${SUFFIX}`, true, null);

  publicPost = await newPost(publicTicket, { is_original: true });
  privatePost = await newPost(publicTicket, { is_private: true });
  notePost = await newPost(publicTicket, { post_type: 'note', author_id: AGENT_ID });
  draftPost = await newPost(publicTicket, { is_draft: true, author_id: AGENT_ID });
  privateTicketPost = await newPost(privateTicket, { is_original: true });

  publicFile = await newFile(publicPost, 'public.txt');
  privatePostFile = await newFile(privatePost, 'private-post.txt');
  deletedFile = await newFile(publicPost, 'deleted.txt', true);
  privateTicketFile = await newFile(privateTicketPost, 'private-ticket.txt');
});

afterAll(async () => {
  if (originalSetting === null) {
    await svc.from('app_settings').delete().eq('key', SETTING);
  } else {
    await svc.from('app_settings').update({ value: originalSetting }).eq('key', SETTING);
  }
  await svc.from('tickets').delete().in('id', [publicTicket, privateTicket].filter(Boolean));
  await svc.from('categories').delete().in('id', [publicCat, privateCat].filter(Boolean));
  if (storagePaths.length > 0) await svc.storage.from('attachments').remove(storagePaths);
});

describe('public ticket browsing off', () => {
  beforeAll(async () => { await setBrowsing(false); });

  it('the anon key reports the setting as off', async () => {
    const { data, error } = await anon.rpc('public_ticket_browsing_enabled');
    expect(error).toBeNull();
    expect(data).toBe(false);
  });

  it('anon reads no tickets, posts, files or categories', async () => {
    expect(await anonTicketIds()).toEqual([]);
    expect(await anonPostIds()).toEqual([]);
    expect(await anonFileIds()).toEqual([]);
    expect(await anonCategoryIds()).toEqual([]);
  });

  it('anon cannot sign a URL for a file on a public post', async () => {
    expect(await anonCanSign(publicFile.path)).toBe(false);
  });

  it('signed-in users still read public tickets and their posts', async () => {
    const { data } = await user.from('tickets').select('id').eq('id', publicTicket);
    expect(data?.map((t) => t.id)).toEqual([publicTicket]);
    const { data: posts } = await user.from('posts').select('id').eq('id', publicPost);
    expect(posts?.map((p) => p.id)).toEqual([publicPost]);
  });
});

describe('public ticket browsing on', () => {
  beforeAll(async () => { await setBrowsing(true); });

  it('the anon key reports the setting as on', async () => {
    const { data, error } = await anon.rpc('public_ticket_browsing_enabled');
    expect(error).toBeNull();
    expect(data).toBe(true);
  });

  it('anon reads public tickets only', async () => {
    expect(await anonTicketIds()).toEqual([publicTicket]);
  });

  it('anon reads the public posts of public tickets only (no private posts, notes or drafts)', async () => {
    const ids = await anonPostIds();
    expect(ids).toEqual([publicPost]);
    expect(ids).not.toContain(privatePost);
    expect(ids).not.toContain(notePost);
    expect(ids).not.toContain(draftPost);
    expect(ids).not.toContain(privateTicketPost);
  });

  it('anon reads files on visible posts only, never deleted ones', async () => {
    expect(await anonFileIds()).toEqual([publicFile.id]);
  });

  it('anon signs URLs for files on visible posts only', async () => {
    expect(await anonCanSign(publicFile.path)).toBe(true);
    expect(await anonCanSign(privatePostFile.path)).toBe(false);
    expect(await anonCanSign(deletedFile.path)).toBe(false);
    expect(await anonCanSign(privateTicketFile.path)).toBe(false);
  });

  it('anon reads non-private categories only', async () => {
    expect(await anonCategoryIds()).toEqual([publicCat]);
  });

  it('anon still cannot write', async () => {
    const { error } = await anon
      .from('posts')
      .insert({ ticket_id: publicTicket, author_id: USER_ID, body: 'anon write' });
    expect(error).not.toBeNull();
    const { data: updated } = await anon
      .from('tickets')
      .update({ title: 'hijacked' })
      .eq('id', publicTicket)
      .select('id');
    expect(updated ?? []).toEqual([]);
  });
});
