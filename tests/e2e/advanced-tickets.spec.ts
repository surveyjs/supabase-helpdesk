import { test, expect, Page } from './fixtures';
import { createServiceRoleClient } from '../helpers/supabase';

async function loginAs(page: Page, email: string, password = 'Password123') {
  const svc = createServiceRoleClient();
  await svc.from('login_attempts').delete().eq('email', email.toLowerCase());

  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/(?:tickets|agent)$/, { timeout: 10000 });
  await expect(page.locator('summary[aria-haspopup="true"]')).toBeVisible({ timeout: 10000 });
}

test.describe('Advanced Tickets', () => {
  test.describe.configure({ mode: 'serial' });

  let sourceTicketId: number;
  let targetTicketId: number;

  test.beforeAll(async () => {
    const svc = createServiceRoleClient();

    // Get ticket type
    const { data: tt } = await svc.from('ticket_types').select('id').limit(1).single();
    const typeId = tt!.id;

    // Create tickets for tests using alice as creator
    const userId = '00000000-0000-0000-0000-000000000014'; // alice

    const tickets = [
      { title: 'E2E Dup Source', slug: 'e2e-dup-source' },
      { title: 'E2E Dup Original', slug: 'e2e-dup-original' },
    ];

    const ids: number[] = [];
    for (const t of tickets) {
      const { data } = await svc
        .from('tickets')
        .insert({ title: t.title, slug: t.slug, creator_id: userId, type_id: typeId })
        .select('id')
        .single();
      ids.push(data!.id);

      // Add original post
      await svc.from('posts').insert({
        ticket_id: data!.id,
        author_id: userId,
        body: `Original post for ${t.title}`,
        post_type: 'post',
        is_original: true,
      });
    }

    sourceTicketId = ids[0];
    targetTicketId = ids[1];
  });

  test.afterAll(async () => {
    const svc = createServiceRoleClient();
    const ticketIds = [sourceTicketId, targetTicketId].filter(Boolean);
    if (ticketIds.length > 0) {
      await svc.from('notifications').delete().in('ticket_id', ticketIds);
      await svc.from('activity_log').delete().in('ticket_id', ticketIds);
      await svc.from('ticket_tags').delete().in('ticket_id', ticketIds);
      await svc.from('ticket_followers').delete().in('ticket_id', ticketIds);
      await svc.from('csat_ratings').delete().in('ticket_id', ticketIds);
      await svc.from('csat_survey_schedule').delete().in('ticket_id', ticketIds);
      await svc.from('sla_timers').delete().in('ticket_id', ticketIds);
      await svc.from('attachments').delete().in('ticket_id', ticketIds);
      await svc.from('posts').delete().in('ticket_id', ticketIds);
      await svc.from('tickets').update({ duplicate_of_id: null, merged_into_id: null }).in('id', ticketIds);
      await svc.from('tickets').delete().in('id', ticketIds);
    }
  });

  test('agent marks ticket as duplicate → ticket closes, system post appears', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto(`/tickets/${sourceTicketId}/e2e-dup-source`);

    // Agent should see Mark as Duplicate button
    await expect(page.getByRole('button', { name: 'Mark as Duplicate', exact: true })).toBeVisible({ timeout: 10000 });

    // Click and fill form
    await page.getByRole('button', { name: 'Mark as Duplicate', exact: true }).click();
    const duplicateDialog = page.getByTestId('mark-duplicate-form');
    await expect(duplicateDialog).toBeVisible();
    const confirm = duplicateDialog.getByRole('button', { name: 'Close as duplicate' });
    await expect(confirm).toBeDisabled();
    const lookup = duplicateDialog.getByRole('searchbox', { name: 'Find original ticket' });
    const target = duplicateDialog.getByRole('button', { name: `Select ticket #${targetTicketId} as original` });
    await expect(lookup).toBeEmpty();
    await expect(target).toBeVisible();
    await expect(duplicateDialog.getByRole('button', { name: `Select ticket #${sourceTicketId} as original` })).toHaveCount(0);

    await lookup.fill('no-such-original-ticket-e2e');
    await expect(duplicateDialog.getByText('No matching tickets.')).toBeVisible();
    await lookup.clear();
    await expect(target).toBeVisible();

    await lookup.fill(`#${targetTicketId}`);
    await target.click();
    await expect(duplicateDialog.getByTestId('duplicate-original-ticket')).toContainText(`#${targetTicketId} · E2E Dup Original`);
    await confirm.click();

    // The link stays on the closed ticket and its conversation remains there.
    const banner = page.getByTestId('duplicate-banner');
    await expect(banner).toBeVisible({ timeout: 15000 });
    await expect(banner.getByRole('link', { name: `#${targetTicketId}` })).toHaveAttribute('href', `/tickets/${targetTicketId}/redirect`);
    await expect(page.getByText('Original post for E2E Dup Source')).toBeVisible();
  });

  test('agent removes duplicate link → label disappears', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto(`/tickets/${sourceTicketId}/e2e-dup-source`);

    // Should see remove duplicate link button
    await expect(page.getByTestId('remove-duplicate-link-btn')).toBeVisible({ timeout: 10000 });
    await page.getByTestId('remove-duplicate-link-btn').click();

    // Duplicate banner should no longer be visible
    await expect(page.locator('.bg-yellow-50', { hasText: 'marked as a duplicate' })).not.toBeVisible({ timeout: 15000 });
  });

  test('regular user does not see Mark as Duplicate button', async ({ page }) => {
    await loginAs(page, 'alice@example.com');
    await page.goto(`/tickets/${sourceTicketId}/e2e-dup-source`);

    await expect(page.getByRole('button', { name: 'Mark as Duplicate', exact: true })).not.toBeVisible({ timeout: 5000 });
  });

  test('admin sees delete button on open ticket', async ({ page }) => {
    await loginAs(page, 'admin@example.com');
    await page.goto(`/tickets/${targetTicketId}/e2e-dup-original`);

    const trigger = page.getByRole('button', { name: 'Delete Ticket', exact: true });
    await trigger.click();
    const confirmation = page.getByRole('alertdialog', { name: `Delete ticket #${targetTicketId}?` });
    await expect(confirmation).toBeVisible();
    await expect(confirmation.getByTestId('delete-confirm-btn')).toHaveText('Delete ticket');
    const cancel = confirmation.getByRole('button', { name: 'Cancel' });
    await expect(cancel).toBeFocused();
    await cancel.click();
    await expect(confirmation).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('non-admin does not see delete button', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto(`/tickets/${targetTicketId}/e2e-dup-original`);

    await expect(page.getByTestId('delete-ticket-btn')).not.toBeVisible({ timeout: 5000 });
  });

  test('agent dashboard shows checkboxes on ticket list', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent');

    await expect(page.getByTestId('select-all-checkbox')).toBeVisible({ timeout: 10000 });
  });

  test('select all checkbox works and shows bulk toolbar', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent');

    await expect(page.getByTestId('select-all-checkbox')).toBeVisible({ timeout: 10000 });
    await page.getByTestId('select-all-checkbox').check();

    // Bulk action toolbar should appear
    await expect(page.getByTestId('bulk-action-toolbar')).toBeVisible({ timeout: 5000 });
  });

  test('regular user does not see checkboxes or bulk toolbar', async ({ page }) => {
    await loginAs(page, 'alice@example.com');

    // Regular users cannot access /agent
    await page.goto('/agent');
    // Should be redirected
    await expect(page).not.toHaveURL('/agent', { timeout: 10000 });
  });
});
