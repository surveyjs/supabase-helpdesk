import { test, expect } from './fixtures';
import { loginViaForm } from '../helpers/auth';
import { createServiceRoleClient } from '../helpers/supabase';

const TITLE = `E2E Customer Type Default ${Date.now()}`;

test.describe('New ticket type (#145)', () => {
  test.afterAll(async () => {
    const admin = createServiceRoleClient();
    const { data } = await admin.from('tickets').select('id').eq('title', TITLE);
    const ids = (data ?? []).map((t) => t.id);
    if (ids.length > 0) {
      await admin.from('posts').delete().in('ticket_id', ids);
      await admin.from('tickets').delete().in('id', ids);
    }
  });

  test('customers do not pick a type; the ticket gets the default type', async ({ page }) => {
    await loginViaForm(page, 'alice@example.com');
    await page.goto('/tickets/new');
    await expect(page.locator('.rc-md-editor').first()).toBeVisible({ timeout: 20000 });

    await expect(page.getByLabel('Type')).toHaveCount(0);
    await expect(page.getByLabel('Urgency')).toBeVisible();

    await page.getByLabel('Title').fill(TITLE);
    await page.locator('[data-testid="markdown-editor"] textarea[name="textarea"]').fill('Which type is this?');
    await page.getByTestId('create-ticket-btn').click();
    await expect(page).toHaveURL(/\/tickets\/\d+\//, { timeout: 15000 });

    const admin = createServiceRoleClient();
    const { data: ticket } = await admin
      .from('tickets')
      .select('type:ticket_types(is_default)')
      .eq('title', TITLE)
      .single();
    const type = Array.isArray(ticket?.type) ? ticket.type[0] : ticket?.type;
    expect(type?.is_default).toBe(true);
  });

  test('agents still pick a type', async ({ page }) => {
    await loginViaForm(page, 'agent.smith@example.com');
    await page.goto('/tickets/new');
    await expect(page.getByLabel('Type')).toBeVisible({ timeout: 20000 });
  });
});
