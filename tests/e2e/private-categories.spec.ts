import { test, expect } from './fixtures';
import { loginViaForm } from '../helpers/auth';
import { createServiceRoleClient } from '../helpers/supabase';

// #142: tickets in a private category (e.g. Account, Billing) are never public.

const SUFFIX = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const PRIVATE_CAT = `Private Product ${SUFFIX}`;
const PUBLIC_CAT = `Public Product ${SUFFIX}`;
const NEW_TITLE = `E2E Private Category New ${SUFFIX}`;
const AGENT_TITLE = `E2E Private Category Sidebar ${SUFFIX}`;

test.describe('Private categories (#142)', () => {
  let privateCat: { id: string; name: string };
  let agentTicket: { id: number; slug: string };

  test.beforeAll(async () => {
    const admin = createServiceRoleClient();
    const { data: cats, error } = await admin
      .from('categories')
      .insert([
        { name: PRIVATE_CAT, is_private: true },
        { name: PUBLIC_CAT, is_private: false },
      ])
      .select('id, name');
    if (error) throw new Error(error.message);
    privateCat = cats.find((c) => c.name === PRIVATE_CAT)!;

    const { data: alice } = await admin.from('profiles').select('id').eq('email', 'alice@example.com').single();
    const { data: type } = await admin.from('ticket_types').select('id').limit(1).single();
    const { data: t, error: tErr } = await admin
      .from('tickets')
      .insert({
        title: AGENT_TITLE,
        slug: `e2e-private-category-sidebar-${SUFFIX}`,
        creator_id: alice!.id,
        type_id: type!.id,
        category_id: privateCat.id,
        is_private: false,
      })
      .select('id, slug, is_private')
      .single();
    if (tErr) throw new Error(tErr.message);
    expect(t.is_private).toBe(true);
    agentTicket = t;
  });

  test.afterAll(async () => {
    const admin = createServiceRoleClient();
    const { data } = await admin.from('tickets').select('id').in('title', [NEW_TITLE, AGENT_TITLE]);
    const ids = (data ?? []).map((t) => t.id);
    if (ids.length > 0) {
      await admin.from('activity_log').delete().in('ticket_id', ids);
      await admin.from('posts').delete().in('ticket_id', ids);
      await admin.from('tickets').delete().in('id', ids);
    }
    await admin.from('categories').delete().in('name', [PRIVATE_CAT, PUBLIC_CAT]);
  });

  test('Public Tickets: the Product filter leaves out private categories', async ({ page }) => {
    await loginViaForm(page, 'bob@example.com');
    await page.goto('/tickets/public');
    const filters = page.getByRole('group', { name: 'Ticket filters' });
    await filters.getByRole('button', { name: 'Product', exact: true }).click();
    await expect(filters.getByRole('option', { name: PUBLIC_CAT, exact: true })).toBeVisible();
    await expect(filters.getByRole('option', { name: PRIVATE_CAT, exact: true })).toHaveCount(0);
  });

  test('New Ticket: a private category locks the Private box, and the ticket is private', async ({ page }) => {
    await loginViaForm(page, 'alice@example.com');
    await page.goto('/tickets/new');
    await expect(page.locator('.rc-md-editor').first()).toBeVisible({ timeout: 20000 });

    const privateBox = page.getByLabel('Private ticket');
    await privateBox.uncheck();
    await expect(privateBox).toBeEnabled();

    await page.getByLabel('Category').selectOption({ label: PRIVATE_CAT });
    await expect(privateBox).toBeChecked();
    await expect(privateBox).toBeDisabled();
    await expect(page.getByTestId('private-category-note')).toContainText(
      `Tickets in the ${PRIVATE_CAT} category are always private.`,
    );

    // Another category gives the box back, with the customer's own choice.
    await page.getByLabel('Category').selectOption({ label: PUBLIC_CAT });
    await expect(privateBox).toBeEnabled();
    await expect(privateBox).not.toBeChecked();
    await page.getByLabel('Category').selectOption({ label: PRIVATE_CAT });

    await page.getByLabel('Title').fill(NEW_TITLE);
    await page.locator('[data-testid="markdown-editor"] textarea[name="textarea"]').fill('My invoice is wrong.');
    await page.getByTestId('create-ticket-btn').click();
    await expect(page).toHaveURL(/\/tickets\/\d+\//, { timeout: 15000 });

    const admin = createServiceRoleClient();
    const { data: ticket } = await admin.from('tickets').select('is_private').eq('title', NEW_TITLE).single();
    expect(ticket?.is_private).toBe(true);
  });

  test('ticket sidebar: Private is read-only for a ticket in a private category', async ({ page }) => {
    await loginViaForm(page, 'agent.smith@example.com');
    await page.goto(`/tickets/${agentTicket.id}/${agentTicket.slug}`);
    const q = page.getByTestId('ticket-sidebar-survey').locator('.sd-question[data-name="is_private"]');
    await expect(q).toBeVisible({ timeout: 15000 });
    await expect(q).toHaveClass(/sd-question--readonly/);
    await expect(page.getByTestId('ticket-sidebar-survey').locator('.sd-question[data-name="status"]'))
      .not.toHaveClass(/sd-question--readonly/);
  });
});
