import { test, expect } from './fixtures';
import { createServiceRoleClient } from '../helpers/supabase';

// "Allow public access for unauthenticated visitors" (req 1.5, 16.10).
// Writes the global allow_public_ticket_browsing setting, so it runs in the
// global-settings project (see GLOBAL_SETTINGS_SPECS).

const SUFFIX = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const PUBLIC_TITLE = `E2E Public Browsing Open ${SUFFIX}`;
const PRIVATE_TITLE = `E2E Public Browsing Closed ${SUFFIX}`;
const PUBLIC_BODY = `Visible original post ${SUFFIX}`;
const PRIVATE_REPLY = `Hidden private reply ${SUFFIX}`;
const NOTE_BODY = `Hidden internal note ${SUFFIX}`;
const SETTING = 'allow_public_ticket_browsing';

type Ticket = { id: number; slug: string };

async function setBrowsing(on: boolean) {
  const svc = createServiceRoleClient();
  const { error } = await svc
    .from('app_settings')
    .upsert({ key: SETTING, value: on ? 'true' : 'false' }, { onConflict: 'key' });
  if (error) throw new Error(error.message);
}

test.describe('Public access for unauthenticated visitors', () => {
  let publicTicket: Ticket;
  let privateTicket: Ticket;
  let original: string | null = null;

  test.beforeAll(async () => {
    const svc = createServiceRoleClient();
    const { data: setting } = await svc.from('app_settings').select('value').eq('key', SETTING).maybeSingle();
    original = setting?.value ?? null;

    const { data: alice } = await svc.from('profiles').select('id').eq('email', 'alice@example.com').single();
    const { data: agent } = await svc.from('profiles').select('id').in('role', ['agent', 'admin']).limit(1).single();
    const { data: type } = await svc.from('ticket_types').select('id').limit(1).single();
    const insertTicket = async (title: string, isPrivate: boolean) => {
      const { data, error } = await svc
        .from('tickets')
        .insert({
          title,
          slug: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
          creator_id: alice!.id,
          type_id: type!.id,
          is_private: isPrivate,
        })
        .select('id, slug')
        .single();
      if (error) throw new Error(error.message);
      return data as Ticket;
    };
    publicTicket = await insertTicket(PUBLIC_TITLE, false);
    privateTicket = await insertTicket(PRIVATE_TITLE, true);

    const { error: postErr } = await svc.from('posts').insert([
      // Every row names every column: a bulk insert sends null for missing ones.
      { ticket_id: publicTicket.id, author_id: alice!.id, body: PUBLIC_BODY, post_type: 'post', is_original: true, is_private: false },
      { ticket_id: publicTicket.id, author_id: agent!.id, body: PRIVATE_REPLY, post_type: 'post', is_original: false, is_private: true },
      { ticket_id: publicTicket.id, author_id: agent!.id, body: NOTE_BODY, post_type: 'note', is_original: false, is_private: false },
      { ticket_id: privateTicket.id, author_id: alice!.id, body: 'Private ticket body', post_type: 'post', is_original: true, is_private: false },
    ]);
    if (postErr) throw new Error(postErr.message);
  });

  test.afterAll(async () => {
    const svc = createServiceRoleClient();
    if (original === null) await svc.from('app_settings').delete().eq('key', SETTING);
    else await svc.from('app_settings').update({ value: original }).eq('key', SETTING);
    const ids = [publicTicket?.id, privateTicket?.id].filter(Boolean);
    if (ids.length > 0) {
      await svc.from('activity_log').delete().in('ticket_id', ids);
      await svc.from('posts').delete().in('ticket_id', ids);
      await svc.from('tickets').delete().in('id', ids);
    }
  });

  test.describe('when off', () => {
    test.beforeAll(async () => { await setBrowsing(false); });

    test('Public Tickets and public ticket pages ask the visitor to log in', async ({ page }) => {
      await page.goto('/tickets/public');
      await expect(page).toHaveURL(/\/login$/);

      const ticketPath = `/tickets/${publicTicket.id}/${publicTicket.slug}`;
      await page.goto(ticketPath);
      await expect(page).toHaveURL(new RegExp(`/login\\?next=${encodeURIComponent(ticketPath)}$`));
      await expect(page.getByRole('link', { name: 'Public Tickets' })).toHaveCount(0);
    });

    test('the REST API gives the anon key no public tickets', async ({ request }) => {
      const res = await request.get(
        `${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/tickets?select=id&id=eq.${publicTicket.id}`,
        { headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY! } },
      );
      expect(res.ok()).toBe(true);
      expect(await res.json()).toEqual([]);
    });
  });

  test.describe('when on', () => {
    test.beforeAll(async () => { await setBrowsing(true); });

    test('the nav links to Public Tickets, which lists public tickets only', async ({ page }) => {
      await page.goto('/help');
      const nav = page.getByRole('navigation').first();
      await nav.getByRole('link', { name: 'Public Tickets' }).click();
      await expect(page).toHaveURL(/\/tickets\/public$/);
      await expect(page.getByRole('heading', { name: 'Public Tickets' })).toBeVisible();

      await page.goto(`/tickets/public?q=${encodeURIComponent(`E2E Public Browsing ${SUFFIX}`)}`);
      await expect(page.getByRole('link', { name: PUBLIC_TITLE })).toBeVisible();
      await expect(page.getByRole('link', { name: PRIVATE_TITLE })).toHaveCount(0);
      // Status and Product filters work for visitors; "Followed by me" needs an account.
      const filters = page.getByRole('group', { name: 'Ticket filters' });
      await expect(filters.getByRole('button', { name: 'Status', exact: true })).toBeVisible();
      await expect(filters.getByRole('button', { name: 'Product', exact: true })).toBeVisible();
      await expect(filters.getByRole('button', { name: /Followed by me/ })).toHaveCount(0);
      await filters.getByRole('button', { name: 'Status', exact: true }).click();
      await filters.getByRole('option', { name: 'Open', exact: true }).click();
      await expect(page).toHaveURL(/status=active/);
      await expect(page.getByRole('link', { name: PUBLIC_TITLE })).toBeVisible();
    });

    test('a public ticket opens read-only, without private posts or notes', async ({ page }) => {
      await page.goto(`/tickets/${publicTicket.id}/${publicTicket.slug}`);
      await expect(page.getByTestId('public-ticket-view')).toBeVisible();
      await expect(page.getByRole('heading', { name: PUBLIC_TITLE })).toBeVisible();
      await expect(page.getByText(PUBLIC_BODY)).toBeVisible();
      await expect(page.getByText(PRIVATE_REPLY)).toHaveCount(0);
      await expect(page.getByText(NOTE_BODY)).toHaveCount(0);
      await expect(page.getByRole('button', { name: /reply/i })).toHaveCount(0);
      await expect(page.locator('textarea')).toHaveCount(0);

      await page.getByTestId('public-ticket-login').getByRole('link', { name: 'Log in' }).click();
      await expect(page).toHaveURL(/\/login\?next=/);
    });

    test('a private ticket still asks the visitor to log in', async ({ page }) => {
      const ticketPath = `/tickets/${privateTicket.id}/${privateTicket.slug}`;
      await page.goto(ticketPath);
      await expect(page).toHaveURL(new RegExp(`/login\\?next=${encodeURIComponent(ticketPath)}$`));
    });

    test('other ticket pages still need an account', async ({ page }) => {
      for (const path of ['/tickets', '/tickets/new']) {
        await page.goto(path);
        await expect(page).toHaveURL(/\/login/);
      }
    });
  });
});
