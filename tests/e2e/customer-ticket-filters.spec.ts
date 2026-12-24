import { test, expect } from './fixtures';
import { createServiceRoleClient } from '../helpers/supabase';
import { loginViaForm } from '../helpers/auth';

// #120: customers can filter My Tickets and Public Tickets by product (category).

const SUFFIX = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const TITLE_A = `E2E Product Filter A ${SUFFIX}`;
const TITLE_B = `E2E Product Filter B ${SUFFIX}`;

test.describe('Customer ticket product filter', () => {
  let catA: { id: string; name: string };

  test.beforeAll(async () => {
    const admin = createServiceRoleClient();
    // Own public categories: seeded Account and Billing are private (#142).
    const { data: cats, error: cErr } = await admin
      .from('categories')
      .insert([{ name: `E2E Product A ${SUFFIX}` }, { name: `E2E Product B ${SUFFIX}` }])
      .select('id, name');
    if (cErr) throw new Error(cErr.message);
    cats.sort((a, b) => a.name.localeCompare(b.name));
    catA = cats[0];
    const { data: alice } = await admin.from('profiles').select('id').eq('email', 'alice@example.com').single();
    const { data: type } = await admin.from('ticket_types').select('id').limit(1).single();
    const { data: bob } = await admin.from('profiles').select('id').eq('email', 'bob@example.com').single();
    const { data: tickets, error } = await admin.from('tickets').insert([
      { title: TITLE_A, slug: `e2e-product-filter-a-${SUFFIX}`, creator_id: alice!.id, type_id: type!.id, category_id: cats[0].id, is_private: false },
      { title: TITLE_B, slug: `e2e-product-filter-b-${SUFFIX}`, creator_id: alice!.id, type_id: type!.id, category_id: cats[1].id, is_private: false },
    ]).select('id, title');
    if (error) throw new Error(error.message);
    const { error: followError } = await admin.from('ticket_followers').insert(
      tickets.map((ticket) => ({ ticket_id: ticket.id, user_id: ticket.title === TITLE_A ? bob!.id : alice!.id })),
    );
    if (followError) throw new Error(followError.message);
  });

  test.afterAll(async () => {
    const admin = createServiceRoleClient();
    await admin.from('tickets').delete().in('title', [TITLE_A, TITLE_B]);
    await admin.from('categories').delete().like('name', `E2E Product % ${SUFFIX}`);
  });

  test('My Tickets: choosing a product narrows the list and keeps the search', async ({ page }) => {
    await loginViaForm(page, 'alice@example.com');
    await page.goto(`/tickets?q=${encodeURIComponent('Product Filter')}`);
    await expect(page.getByText(TITLE_A)).toBeVisible();
    await expect(page.getByText(TITLE_B)).toBeVisible();

    const filters = page.getByRole('group', { name: 'Ticket filters' });
    await filters.getByRole('button', { name: 'Product', exact: true }).click();
    await filters.getByRole('option', { name: catA.name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`category=${catA.id}`));
    await expect(page).toHaveURL(/q=Product\+Filter|q=Product%20Filter/);
    await expect(page.getByText(TITLE_A)).toBeVisible();
    await expect(page.getByText(TITLE_B)).toHaveCount(0);

    // The quick filters combine with each other and keep the search.
    await filters.getByRole('button', { name: 'Status', exact: true }).click();
    await filters.getByRole('option', { name: 'Open', exact: true }).click();
    await expect(page).toHaveURL(/status=active/);
    await expect(page).toHaveURL(new RegExp(`category=${catA.id}`));
  });

  test('Public Tickets: product filter and the category shown on each row', async ({ page }) => {
    await loginViaForm(page, 'bob@example.com');
    await page.goto(`/tickets/public?category=${catA.id}&q=${encodeURIComponent('Product Filter')}`);
    const filters = page.getByRole('group', { name: 'Ticket filters' });
    await expect(filters.getByRole('button', { name: `Product: ${catA.name}`, exact: true })).toBeVisible();
    const row = page.getByRole('listitem').filter({ hasText: TITLE_A });
    await expect(row).toBeVisible();
    await expect(row.getByTestId('ticket-category')).toHaveText(catA.name);
    await expect(page.getByText(TITLE_B)).toHaveCount(0);

    await filters.getByRole('button', { name: 'Clear Product', exact: true }).click();
    await expect(page.getByText(TITLE_B)).toBeVisible();
  });

  test('empty search results keep customer filters until Clear All', async ({ page }) => {
    await loginViaForm(page, 'alice@example.com');
    const filters = page.getByRole('group', { name: 'Ticket filters' });
    const search = 'zzzxqtestempty';

    for (const path of ['/tickets', '/tickets?view=team', '/tickets/public']) {
      const url = new URL(path, 'http://localhost:3001');
      url.searchParams.set('q', search);
      url.searchParams.set('category', catA.id);
      await page.goto(url.pathname + url.search);
      await expect(page.getByText('No tickets match your search and filters.', { exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Create your first ticket', exact: true })).toHaveCount(0);
      await expect(filters.getByRole('button', { name: `Product: ${catA.name}`, exact: true })).toBeVisible();

      await filters.getByRole('button', { name: 'Clear All', exact: true }).click();
      await expect(page).not.toHaveURL(/category=/);
      await expect(page.getByRole('searchbox')).toHaveValue(search);
      await expect(page.getByText('No tickets match your search and filters.', { exact: true })).toBeVisible();
    }
  });

  test('Public Tickets: Followed by me filters by the signed-in customer', async ({ page }) => {
    await loginViaForm(page, 'bob@example.com');
    await page.goto('/tickets/public?q=Product+Filter');
    const filters = page.getByRole('group', { name: 'Ticket filters' });

    await filters.getByRole('button', { name: 'Followed by me', exact: true }).click();
    await filters.getByRole('option', { name: 'Yes', exact: true }).click();
    await expect(page).toHaveURL(/followed=1/);
    await expect(page.getByText(TITLE_A)).toBeVisible();
    await expect(page.getByText(TITLE_B)).toHaveCount(0);

    await filters.getByRole('button', { name: 'Followed by me: Yes', exact: true }).click();
    await filters.getByRole('option', { name: 'No', exact: true }).click();
    await expect(page).toHaveURL(/followed=0/);
    await expect(page.getByText(TITLE_B)).toBeVisible();
    await expect(page.getByText(TITLE_A)).toHaveCount(0);

    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(filters.getByRole('button', { name: 'Followed by me: No', exact: true })).toBeVisible();
    await filters.getByRole('button', { name: 'Clear Followed by me', exact: true }).click();
    await expect(page.getByText(TITLE_A)).toBeVisible();
    await expect(page.getByText(TITLE_B)).toBeVisible();
  });
});
