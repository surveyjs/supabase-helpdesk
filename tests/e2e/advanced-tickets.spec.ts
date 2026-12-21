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
  let mergeSourceId: number;
  let mergeTargetId: number;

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
      { title: 'E2E Merge Source', slug: 'e2e-merge-source' },
      { title: 'E2E Merge Target', slug: 'e2e-merge-target' },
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
    mergeSourceId = ids[2];
    mergeTargetId = ids[3];

    // Add extra post on merge source
    await svc.from('posts').insert({
      ticket_id: mergeSourceId,
      author_id: '00000000-0000-0000-0000-000000000012', // agent.smith
      body: 'Agent reply on merge source for E2E',
      post_type: 'post',
    });
  });

  test.afterAll(async () => {
    const svc = createServiceRoleClient();
    const ticketIds = [sourceTicketId, targetTicketId, mergeSourceId, mergeTargetId].filter(Boolean);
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
    await duplicateDialog.getByRole('searchbox', { name: 'Find original ticket' }).fill(`#${targetTicketId}`);
    await duplicateDialog.getByRole('button', { name: `Select ticket #${targetTicketId} as original` }).click();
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

  test('agent merges source into target → source becomes read-only stub', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');

    // Re-open source ticket first
    const svc = createServiceRoleClient();
    await svc.from('tickets').update({ status: 'open', duplicate_of_id: null }).eq('id', mergeSourceId);

    await page.goto(`/tickets/${mergeSourceId}/e2e-merge-source`);

    // Agent should see Merge button
    await expect(page.getByRole('button', { name: 'Merge into…', exact: true })).toBeVisible({ timeout: 10000 });

    // Click and fill form
    await page.getByRole('button', { name: 'Merge into…', exact: true }).click();
    await expect(page.getByTestId('merge-ticket-form')).toBeVisible();
    const mergeDialog = page.getByTestId('merge-ticket-form');
    const continueButton = mergeDialog.getByRole('button', { name: 'Continue' });
    await expect(continueButton).toBeDisabled();
    const destinationSearch = mergeDialog.getByRole('searchbox', { name: 'Find destination ticket' });
    const destinationOption = mergeDialog.getByRole('button', { name: `Select ticket #${mergeTargetId} as destination` });
    await destinationSearch.fill(`#${mergeTargetId}`);
    await destinationOption.click();
    await expect(destinationSearch).toBeHidden();
    await mergeDialog.getByRole('button', { name: 'Clear destination ticket' }).click();
    await expect(destinationSearch).toBeFocused();
    await expect(continueButton).toBeDisabled();
    await destinationSearch.fill(`#${mergeTargetId}`);
    await destinationOption.click();
    await continueButton.click();
    await expect(mergeDialog.getByRole('heading', { name: 'Review ticket merge' })).toBeVisible();
    await expect(mergeDialog.getByTestId('merge-source-ticket')).toContainText(`#${mergeSourceId} · E2E Merge Source`);
    await expect(mergeDialog.getByTestId('merge-destination-ticket')).toContainText(`#${mergeTargetId} · E2E Merge Target`);
    await expect(mergeDialog.getByLabel('Note visibility')).toHaveValue('private');
    const mergeNote = mergeDialog.getByRole('textbox', { name: 'Merge note', exact: true });
    await mergeNote.fill('**E2E merge context**');
    await mergeDialog.getByRole('button', { name: 'Back', exact: true }).click();
    await continueButton.click();
    await expect(mergeNote).toHaveValue('**E2E merge context**');
    await mergeDialog.getByRole('button', { name: 'Merge tickets', exact: true }).click();

    // Wait for merge action to complete (form closes when done)
    await expect(page.getByTestId('merge-ticket-form')).not.toBeVisible({ timeout: 30000 });

    // Reload to pick up revalidated server data
    await page.reload();

    // Should show merge banner with link to target
    const mergeBanner = page.getByTestId('merge-banner');
    await expect(mergeBanner).toBeVisible({ timeout: 10000 });
    await expect(mergeBanner.getByText(`#${mergeTargetId}`)).toBeVisible();
  });

  test('merged ticket stub is read-only — no reply form', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto(`/tickets/${mergeSourceId}/e2e-merge-source`);

    // Merge banner should be present
    await expect(page.getByTestId('merge-banner')).toBeVisible({ timeout: 10000 });

    // Reply form should NOT be visible in the main content area
    const mainContent = page.getByTestId('ticket-main-content');
    await expect(mainContent.getByRole('heading', { name: 'Reply' })).not.toBeVisible({ timeout: 3000 });

    // Ticket info should show merged read-only status text in sidebar
    const sidebar = page.getByTestId('ticket-sidebar');
    await expect(sidebar.getByText('Read-only (merged)')).toBeVisible({ timeout: 3000 });
  });

  test('admin sees delete button on open ticket', async ({ page }) => {
    await loginAs(page, 'admin@example.com');
    await page.goto(`/tickets/${targetTicketId}/e2e-dup-original`);

    await expect(page.getByTestId('delete-ticket-btn')).toBeVisible({ timeout: 10000 });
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
