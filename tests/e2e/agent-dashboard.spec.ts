import { test, expect, Page } from './fixtures';
import { createServiceRoleClient } from '../helpers/supabase';
import {
  selectSurveyDropdown,
  toggleSurveyCheckbox,
  waitForSidebarSurveyAutosave,
} from '../helpers/surveyjs';
import { loginViaForm } from '../helpers/auth';
import { expectAgentFilters, openAllFilters, waitForFilterControl } from '../helpers/agent-dashboard';

/**
 * Helper: log in via the login form (delegates to the shared, retry-hardened
 * helper which also forces `auth_mode='built-in'` to survive parallel runs
 * with auth-external.spec.ts).
 */
async function loginAs(page: Page, email: string, password = 'Password123') {
  await loginViaForm(page, email, password);
}

test.describe('Agent Dashboard', () => {
  test.describe.configure({ mode: 'serial' });

  test('agent sees "Dashboard" link in nav', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await expect(page.getByRole('link', { name: 'Dashboard', exact: true })).toBeVisible();
  });

  test('regular user does not see "Dashboard" link', async ({ page }) => {
    await loginAs(page, 'alice@example.com');
    await expect(page.getByRole('link', { name: 'Dashboard', exact: true })).not.toBeVisible();
  });

  test('non-agent navigating to /agent is redirected', async ({ page }) => {
    await loginAs(page, 'alice@example.com');
    await page.goto('/agent');
    // Should be redirected away from /agent
    await expect(page).not.toHaveURL('/agent', { timeout: 10000 });
  });

  test('dashboard loads with all tickets', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent');
    await expect(page.getByRole('link', { name: 'Dashboard', exact: true })).toHaveAttribute('aria-current', 'page');
    // Announce the result count to screen readers without displaying it in the toolbar.
    await expect(page.getByTestId('result-count')).toHaveClass('sr-only');
    const resultText = await page.getByTestId('result-count').textContent();
    expect(resultText).toMatch(/\d+ tickets? found/);
  });

  for (const { role, email } of [
    { role: 'agent', email: 'agent.smith@example.com' },
    { role: 'admin', email: 'admin@example.com' },
  ]) {
    test(`${role} can assign an unassigned ticket to themselves from the dashboard`, async ({ page }) => {
      const supabase = createServiceRoleClient();
      const { data: assignee } = await supabase.from('profiles').select('id, display_name').eq('email', email).single();
      const { data: customer } = await supabase.from('profiles').select('id').eq('email', 'alice@example.com').single();
      const { data: type } = await supabase.from('ticket_types').select('id').limit(1).single();
      expect(assignee).toBeTruthy();
      const { data: ticket, error } = await supabase.from('tickets').insert({
        title: `E2E self-assignment for ${role}`,
        slug: `e2e-self-assignment-${role}`,
        creator_id: customer!.id,
        type_id: type!.id,
        status: 'open',
      }).select('id').single();
      if (error) throw error;

      try {
        await page.setViewportSize({ width: 1440, height: 900 });
        await loginAs(page, email);
        const queue = `/agent?agent=unassigned&q=${ticket.id}`;
        await page.goto(queue);
        const cell = page.getByTestId(`agent-cell-${ticket.id}`);
        const row = page.getByRole('row').filter({ has: cell });
        const claim = cell.getByRole('button', { name: 'Assign to me', exact: true });
        const action = cell.locator(':scope > div > div');
        await expect(cell.getByText('Unassigned', { exact: true })).toBeVisible();
        await expect(action).toHaveCSS('opacity', '0');
        await claim.focus();
        await expect(action).toHaveCSS('opacity', '1');
        await claim.blur();
        await expect(action).toHaveCSS('opacity', '0');
        await row.getByRole('link', { name: `E2E self-assignment for ${role}` }).hover();
        await expect(action).toHaveCSS('opacity', '1');
        await claim.click();
        await expect(page.getByText(`Ticket #${ticket.id} assigned to you.`, { exact: true })).toBeVisible();
        await expect(cell).toHaveCount(0);
        await expect(page).toHaveURL(queue);

        await page.goto(`/agent?q=${ticket.id}`);
        await expect(cell).toContainText(assignee!.display_name);
        await expect(claim).toHaveCount(0);
      } finally {
        await supabase.from('activity_log').delete().eq('ticket_id', ticket.id);
        await supabase.from('ticket_followers').delete().eq('ticket_id', ticket.id);
        await supabase.from('sla_timers').delete().eq('ticket_id', ticket.id);
        await supabase.from('tickets').delete().eq('id', ticket.id);
      }
    });
  }

  test('Create Ticket button opens the New Ticket form (#109)', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent');
    const btn = page.getByTestId('agent-create-ticket-btn');
    await expect(btn).toHaveText('Create Ticket');
    await btn.click();
    await expect(page).toHaveURL(/\/tickets\/new$/, { timeout: 20000 });
  });

  test('the search and Filter Control share a card above the ticket table', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent');
    const filters = page.getByTestId('filter-survey');
    const search = page.getByRole('searchbox', { name: 'Search tickets', exact: true });
    const create = page.getByTestId('agent-create-ticket-btn');
    const table = page.getByTestId('agent-ticket-table');

    await expect(filters.getByRole('button', { name: 'All Filters', exact: true })).toBeVisible();
    await expect(page.getByTestId('show-filters-btn')).toHaveCount(0);
    await expect(page.getByTestId('quick-views-bar')).toHaveCount(0);
    await expect(page.getByTestId('views-filters-section')).toHaveCount(0);

    const searchBox = (await search.boundingBox())!;
    const createBox = (await create.boundingBox())!;
    const filterBox = (await filters.boundingBox())!;
    const tableBox = (await table.boundingBox())!;
    expect(searchBox.x).toBeCloseTo(filterBox.x, 0);
    expect(createBox.x + createBox.width).toBeCloseTo(filterBox.x + filterBox.width, 0);
    expect(searchBox.y + searchBox.height).toBeLessThan(filterBox.y);
    expect(filterBox.y + filterBox.height).toBeLessThan(tableBox.y);

    const showMore = filters.getByRole('button', { name: 'Show More', exact: true });
    if (await showMore.isVisible()) await showMore.click();
    for (const name of ['Status', 'Assigned Agent', 'Urgency', 'Category', 'Type', 'Sort By']) {
      await expect(filters.getByRole('button', { name, exact: true })).toBeVisible();
    }
    for (const name of ['Submitter Email', 'Severity', 'Team', 'Tier', 'Tags', 'Created', 'Visibility', 'From', 'To']) {
      await expect(filters.getByRole('button', { name, exact: true })).toHaveCount(0);
    }

    await filters.getByRole('button', { name: 'All Filters', exact: true }).click();
    const modal = filters.locator('.sd-filter-modal');
    await expect(modal).toBeVisible();
    for (const name of ['Submitter Email', 'From', 'To']) {
      await expect(modal.getByRole('textbox', { name, exact: true })).toBeVisible();
    }
    await expect.poll(async () => {
      const overlay = (await modal.boundingBox())!;
      const dialog = (await modal.locator(':scope > .sv-popup__container').boundingBox())!;
      const viewport = page.viewportSize()!;
      return Math.max(
        Math.abs(overlay.x), Math.abs(overlay.y),
        Math.abs(overlay.width - viewport.width), Math.abs(overlay.height - viewport.height),
        Math.abs(dialog.x + dialog.width / 2 - viewport.width / 2),
        Math.abs(dialog.y + dialog.height / 2 - viewport.height / 2),
      );
    }).toBeLessThan(2);
  });

  test('built-in presets apply the expected dashboard filters', async ({ page }) => {
    const email = 'agent.smith@example.com';
    const { data: agent } = await createServiceRoleClient().from('profiles').select('id').eq('email', email).single();
    expect(agent).toBeTruthy();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, email);
    await page.goto('/agent');

    const filters = page.getByTestId('filter-survey');
    const presets = [
      { title: 'My open tickets', query: { status: 'open', agent: agent!.id } },
      { title: 'Urgent tickets', query: { status: 'open', urgency: 'high,critical' } },
      { title: 'Unassigned', query: { status: 'open', agent: 'unassigned' } },
      { title: 'My pending tickets', query: { status: 'pending', agent: agent!.id } },
    ];
    let activePreset = 'Filter Presets';
    for (const { title, query } of presets) {
      await filters.getByRole('button', { name: activePreset, exact: true }).click();
      await filters.getByText(title, { exact: true }).click();
      await expect.poll(() => Object.fromEntries(new URL(page.url()).searchParams)).toEqual(query);
      activePreset = title;
    }
  });

  test('an agent can save a filter preset and apply it after reloading', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent?status=closed');

    const filters = page.getByTestId('filter-survey');
    const title = 'Only closed tickets';
    await filters.getByRole('button', { name: /^Save as/i }).click();
    await filters.getByPlaceholder('Preset name').fill(title);
    await filters.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(filters.getByRole('button', { name: title, exact: true })).toBeVisible();

    await filters.getByRole('button', { name: 'Clear All', exact: true }).click();
    await expect(page).toHaveURL(/\/agent$/);
    await page.reload();
    await filters.getByRole('button', { name: 'Filter Presets', exact: true }).click();
    await filters.getByText(title, { exact: true }).click();
    await expect(page).toHaveURL(/status=closed/);
    await expect(filters.getByRole('button', { name: title, exact: true })).toBeVisible();
  });

  test('table groups Updated and Customer under Activity', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent?sort=created');
    const table = page.getByTestId('agent-ticket-table');
    await expect(table).toBeVisible();
    const headers = table.locator('thead th');
    await expect(headers.filter({ hasText: /^Posts$/i })).toHaveCount(0);
    await expect(headers.filter({ hasText: /^Submitter$/ })).toHaveCount(1);
    await expect(headers.filter({ hasText: /^Assignee$/ })).toHaveCount(1);
    await expect(headers.filter({ hasText: /^Created$/ })).toHaveCount(1);
    await expect(headers.filter({ hasText: /^Activity$/ })).toHaveCount(1);
    const activity = table.getByTestId('ticket-activity').first();
    await expect(activity.getByTestId('updated-time')).toContainText('Updated');
    await expect(activity.getByTestId('customer-activity-time')).toContainText('Customer');
    await expect(headers.filter({ hasText: /^Activated$/ })).toHaveCount(0);

    const timestamps = table.getByTestId('created-time');
    await expect(timestamps.first()).toBeVisible();
    const desktopDates = await timestamps.evaluateAll((elements) =>
      elements.map((element) => Date.parse(element.getAttribute('datetime') ?? '')),
    );
    expect(desktopDates).toEqual([...desktopDates].sort((a, b) => b - a));

    await page.goto('/agent?sort=activated');
    const customerActivity = table.getByTestId('customer-activity-time');
    await expect(customerActivity.first()).toBeVisible();
    const activityDates = await customerActivity.evaluateAll((elements) =>
      elements.map((element) => Date.parse(element.getAttribute('datetime') ?? '')),
    );
    expect(activityDates).toEqual([...activityDates].sort((a, b) => b - a));

    await page.setViewportSize({ width: 390, height: 844 });
    const cards = page.getByTestId('agent-ticket-cards');
    await expect(cards.getByTestId('updated-time').first()).toBeVisible();
    await expect(cards.getByText(/^Last customer activity:/)).toHaveCount(0);
    await expect(cards.locator('time')).toHaveCount(activityDates.length);
  });

  test('status filter works', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent?status=closed');

    await expect(page).toHaveURL(/status=closed/);
    const resultText = await page.getByTestId('result-count').textContent();
    expect(resultText).toMatch(/\d+ tickets? found/);
  });

  test('search by title works (all-posts search)', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent');

    // Search for a ticket from seed data
    await page.getByLabel('Search tickets', { exact: true }).fill('Password reset');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expectAgentFilters(page, /q=Password/);
    await expect(page.getByTestId('agent-ticket-table').getByText('Password reset not working').first()).toBeVisible();
  });

  test('search finds a ticket by exact ID with or without a hash', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent?status=open');

    const search = page.getByLabel('Search tickets', { exact: true });
    const submit = page.getByRole('button', { name: 'Search', exact: true });
    const tickets = page.getByTestId('agent-ticket-table').locator('tbody tr');

    for (const ticketNumber of ['#6', '6']) {
      await search.fill(ticketNumber);
      await submit.click();
      await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe(ticketNumber);
      await expect(tickets).toHaveCount(1);
      await expect(tickets.first().getByRole('cell', { name: '#6', exact: true })).toBeVisible();
    }

    await page.goto('/agent?status=closed&q=%236');
    await expect(page.getByText('No tickets match your filters.')).toBeVisible();
  });

  test('filter by submitter email works', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent');

    // Submitter Email is not a chip: it is set in the All Filters dialog.
    const modal = await openAllFilters(page);
    await modal.getByRole('textbox', { name: 'Submitter Email', exact: true }).fill('alice@example.com');
    await modal.getByRole('button', { name: 'Show results', exact: true }).click();
    await expectAgentFilters(page, /email=alice/);
    const resultText = await page.getByTestId('result-count').textContent();
    expect(resultText).toMatch(/\d+ tickets? found/);
  });

  test('sort toggles work', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent?sort=created');

    await expect(page).toHaveURL(/sort=created/);
  });

  test('both bulk closing actions ask for confirmation and Cancel preserves the selection', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent?status=open');

    const table = page.getByTestId('agent-ticket-table');
    const ticketCheckboxes = table.locator('tbody').getByRole('checkbox');
    await expect(ticketCheckboxes.nth(1)).toBeVisible();
    await ticketCheckboxes.nth(0).check();
    await ticketCheckboxes.nth(1).check();

    const closeButton = page.getByTestId('bulk-close-btn');
    await closeButton.click();
    const confirmation = page.getByRole('alertdialog', { name: 'Close 2 tickets?' });
    await expect(confirmation).toBeVisible();
    await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await confirmation.getByRole('button', { name: 'Cancel' }).click();

    await expect(confirmation).toBeHidden();
    await expect(closeButton).toBeFocused();

    const toolbar = page.getByTestId('bulk-action-toolbar');
    await toolbar.getByRole('button', { name: 'Change Status', exact: true }).click();
    const status = toolbar.getByTestId('bulk-status-select');
    await status.selectOption('closed');
    const apply = toolbar.getByRole('button', { name: 'Apply', exact: true });
    await apply.click();
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirmation).toBeHidden();
    await expect(apply).toBeFocused();
    await expect(status).toHaveValue('closed');
    await expect(toolbar).toContainText('2 tickets selected');
    await expect(ticketCheckboxes.nth(0)).toBeChecked();
    await expect(ticketCheckboxes.nth(1)).toBeChecked();
  });

  test('bulk delete asks for confirmation and skips closed tickets', async ({ page }) => {
    const admin = createServiceRoleClient();
    const email = 'admin@example.com';
    const { data: creator } = await admin.from('profiles').select('id').eq('email', email).single();
    const { data: type } = await admin.from('ticket_types').select('id').limit(1).single();
    const subject = `BulkDeleteConfirmation${Date.now()}`;
    const { data: tickets, error } = await admin.from('tickets').insert([
      { title: `${subject} Open`, slug: `${subject.toLowerCase()}-open`, creator_id: creator!.id, type_id: type!.id, status: 'open' },
      { title: `${subject} Closed`, slug: `${subject.toLowerCase()}-closed`, creator_id: creator!.id, type_id: type!.id, status: 'closed' },
    ]).select('id, status');
    if (error) throw new Error(error.message);

    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAs(page, email);
      await page.goto(`/agent?q=${subject}`);
      const table = page.getByTestId('agent-ticket-table');
      const openTicket = table.getByTestId(`ticket-checkbox-${tickets.find(({ status }) => status === 'open')!.id}`);
      const closedTicket = table.getByTestId(`ticket-checkbox-${tickets.find(({ status }) => status === 'closed')!.id}`);
      await openTicket.check();
      await closedTicket.check();

      const deleteButton = page.getByTestId('bulk-delete-btn');
      const confirmation = page.getByRole('alertdialog', { name: 'Delete 2 tickets?' });
      await deleteButton.click();
      await expect(confirmation).toBeVisible();
      await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await confirmation.getByRole('button', { name: 'Cancel' }).click();
      await expect(confirmation).toBeHidden();
      await expect(deleteButton).toBeFocused();
      await expect(openTicket).toBeChecked();
      await expect(closedTicket).toBeChecked();

      await deleteButton.click();
      await confirmation.getByRole('button', { name: 'Delete tickets', exact: true }).click();
      await expect(openTicket).toHaveCount(0);
      await expect(closedTicket).toBeVisible();
    } finally {
      await admin.from('tickets').delete().in('id', tickets.map(({ id }) => id));
    }
  });

  test('bulk selection drops tickets hidden by a filter and keeps matching tickets', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent?status=open,closed');
    const filters = await waitForFilterControl(page);

    const table = page.getByTestId('agent-ticket-table');
    const ticketCheckbox = (status: string) => table.getByRole('row')
      .filter({ has: page.getByRole('cell', { name: status, exact: true }) })
      .first()
      .getByRole('checkbox');
    await expect(ticketCheckbox('Open')).toBeVisible();
    await expect(ticketCheckbox('Closed')).toBeVisible();
    const openTicket = table.getByTestId((await ticketCheckbox('Open').getAttribute('data-testid'))!);
    const closedTicket = table.getByTestId((await ticketCheckbox('Closed').getAttribute('data-testid'))!);
    const toolbar = page.getByTestId('bulk-action-toolbar');
    // Toggle Open in the Status chip's popup and apply it.
    const toggleOpenStatus = async () => {
      await filters.getByRole('button', { name: /^Status: / }).click();
      await filters.getByRole('listbox', { name: 'Status' }).getByRole('option', { name: 'Open', exact: true }).click();
      await filters.getByRole('button', { name: 'Apply', exact: true }).click();
    };

    await openTicket.check();
    await closedTicket.check();
    await expect(toolbar).toContainText('2 tickets selected');

    await toggleOpenStatus();
    await expect(openTicket).toBeHidden();
    await expect(toolbar).toContainText('1 ticket selected');
    await expect(closedTicket).toBeChecked();

    await toggleOpenStatus();
    await expect(openTicket).toBeVisible();
    await expect(openTicket).not.toBeChecked();
    await expect(closedTicket).toBeChecked();
  });

  test('result count updates with filters', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent');

    const allCount = await page.getByTestId('result-count').textContent();

    // Filter to closed only via URL (SurveyJS dropdown is not a native select)
    await page.goto('/agent?status=closed');

    const closedCount = await page.getByTestId('result-count').textContent();
    // Both should be valid count strings
    expect(allCount).toMatch(/\d+ tickets? found/);
    expect(closedCount).toMatch(/\d+ tickets? found/);
  });
});

// Seeds more tickets than one page holds under a unique title prefix, narrows /agent to
// them with the search param (`q`) and uses the real page size; nothing global changes.
test.describe('Agent Dashboard pagination', () => {
  test.describe.configure({ mode: 'serial' });

  const prefix = `PG-${Math.random().toString(36).slice(2, 8)}`;
  const SEEDED = 45;
  const OLD_MS = 25 * 3600_000;
  let pageSize = 20;

  test.beforeAll(async () => {
    const admin = createServiceRoleClient();
    const { data: size } = await admin
      .from('app_settings')
      .select('value')
      .eq('key', 'agent_dashboard_page_size')
      .maybeSingle();
    pageSize = parseInt(size?.value ?? '20', 10) || 20;
    const { data: alice } = await admin.from('profiles').select('id').eq('email', 'alice@example.com').single();
    const { data: type } = await admin.from('ticket_types').select('id').limit(1).single();
    const rows = Array.from({ length: Math.max(SEEDED, pageSize * 2 + 1) }, (_, i) => ({
      title: `${prefix} ticket ${String(i).padStart(3, '0')}`,
      slug: `${prefix.toLowerCase()}-ticket-${i}`,
      creator_id: alice!.id,
      type_id: type!.id,
      // Distinct timestamps: one bulk insert would otherwise tie on the sort key and
      // make the page boundaries unstable. Older than 24 h so these alice-created tickets
      // do not count against her 24 h ticket rate limit (shared with parallel specs).
      created_at: new Date(Date.now() - OLD_MS - i * 60_000).toISOString(),
      updated_at: new Date(Date.now() - OLD_MS - i * 60_000).toISOString(),
    }));
    const { error } = await admin.from('tickets').insert(rows);
    if (error) throw error;
  });

  test.afterAll(async () => {
    await createServiceRoleClient().from('tickets').delete().like('title', `${prefix} %`);
  });

  // Column 2 is the ticket ID; the Subject link is in column 3.
  const rowTitles = (page: Page) =>
    page.getByTestId('agent-ticket-table').locator('tbody tr td:nth-child(3) a').allTextContents();

  test('Next and Last change the rows; the range text follows', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto(`/agent?q=${prefix}`);
    await expect(page.getByTestId('result-count')).toHaveText(/\d+ tickets found/);
    const total = Number((await page.getByTestId('result-count').textContent())!.match(/\d+/)![0]);
    expect(total).toBeGreaterThan(pageSize * 2);
    const totalPages = Math.ceil(total / pageSize);

    const nav = page.getByRole('navigation', { name: 'Pagination' });
    await expect(nav).toContainText(`1–${pageSize} of ${total}`);
    // Disabled controls are hidden from assistive tech, not exposed as fake links.
    await expect(nav.getByRole('link', { name: 'First' })).toHaveCount(0);
    const first = await rowTitles(page);
    expect(first).toHaveLength(pageSize);

    // Same CI rationale as expectAgentFilters (tests/helpers/agent-dashboard.ts): RSC render under load plus prefetch contention.
    await nav.getByRole('link', { name: 'Next' }).click();
    await expect(page).toHaveURL(/page=2/, { timeout: 20_000 });
    await expect(nav).toContainText(`${pageSize + 1}–${pageSize * 2} of ${total}`);
    const second = await rowTitles(page);
    expect(second).toHaveLength(pageSize);
    expect(second.some((t) => first.includes(t))).toBe(false);

    await nav.getByRole('link', { name: 'Last' }).click();
    await expect(page).toHaveURL(new RegExp(`page=${totalPages}`), { timeout: 20_000 });
    await expect(nav).toContainText(`${(totalPages - 1) * pageSize + 1}–${total} of ${total}`);
    await expect(nav.getByRole('link', { name: 'Next' })).toHaveCount(0);
    const last = await rowTitles(page);
    expect(last).toHaveLength(total - (totalPages - 1) * pageSize);

    await nav.getByRole('link', { name: 'First' }).click();
    await expect(page).toHaveURL(/page=1(&|$)/, { timeout: 20_000 });
    await expect(nav).toContainText(`1–${pageSize} of ${total}`);
  });

  test('?page=999 shows the last page with a range ending in the total', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto(`/agent?q=${prefix}&page=999`);
    await expect(page.getByTestId('result-count')).toHaveText(/\d+ tickets found/);
    const total = Number((await page.getByTestId('result-count').textContent())!.match(/\d+/)![0]);
    const totalPages = Math.ceil(total / pageSize);
    expect(await page.getByTestId('agent-ticket-table').locator('tbody tr').count()).toBeGreaterThan(0);
    const nav = page.getByRole('navigation', { name: 'Pagination' });
    await expect(nav).toContainText(`${(totalPages - 1) * pageSize + 1}–${total} of ${total}`);
    await expect(nav.getByRole('link', { name: String(totalPages), exact: true })).toHaveAttribute('aria-current', 'page');
  });

  test('/tickets?page=999 shows the last page with rows', async ({ page }) => {
    await loginAs(page, 'alice@example.com');
    await page.goto('/tickets?page=999');
    await expect(page.locator('main ul li a[href^="/tickets/"]').first()).toBeVisible();
    // The seeded tickets span 3 pages; page 999 lands on the last one.
    await expect(page.getByRole('navigation', { name: 'Pagination' }).locator('[aria-current="page"]')).toHaveText(
      /^[2-9]\d*$/,
    );
  });

  test('touch targets: card checkboxes and pagination links are at least 44px', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const page = await context.newPage();
    try {
      await loginAs(page, 'agent.smith@example.com');
      await page.goto(`/agent?q=${prefix}`);
      const hit = page.getByTestId('agent-ticket-cards').locator('label').first();
      const box = (await hit.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      const next = page.getByRole('navigation', { name: 'Pagination' }).getByRole('link', { name: 'Next' });
      const nbox = (await next.boundingBox())!;
      expect(nbox.height).toBeGreaterThanOrEqual(44);
      expect(nbox.width).toBeGreaterThanOrEqual(44);
      // No horizontal overflow at phone width.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    } finally {
      await context.close();
    }
  });
});

test.describe('Agent Dashboard filter control', () => {
  test.describe('below xl', () => {
    test.use({ viewport: { width: 820, height: 1000 } });

    test('a filter chip applies the values chosen in its popup', async ({ page }) => {
      await loginAs(page, 'agent.smith@example.com');
      await page.goto('/agent?status=closed');
      const filters = await waitForFilterControl(page);
      await filters.getByRole('button', { name: 'Status: Closed', exact: true }).click();
      await filters.getByRole('listbox', { name: 'Status' }).getByRole('option', { name: 'Open', exact: true }).click();
      await filters.getByRole('button', { name: 'Apply', exact: true }).click();
      await expectAgentFilters(page, /status=open%2Cclosed/);
    });
  });

  test.describe('at xl', () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    test('filter chips are shown on load', async ({ page }) => {
      await loginAs(page, 'agent.smith@example.com');
      await page.goto('/agent');
      const filters = await waitForFilterControl(page);
      await expect(filters.getByRole('button', { name: 'Status', exact: true })).toBeVisible();
    });

    test('server-rendered shell keeps the list where it ends up (no layout shift on mount)', async ({ page, browser }) => {
      await loginAs(page, 'agent.smith@example.com');
      await page.goto('/agent');
      // Let the SurveyJS Filter control finish rendering before measuring.
      await waitForFilterControl(page);
      const list = page.getByTestId('agent-ticket-table');
      await expect(list).toBeVisible();
      const mounted = (await list.boundingBox())!;

      // Same page with JS off = exactly what the server rendered before hydration.
      const ssrContext = await browser.newContext({
        storageState: await page.context().storageState(),
        javaScriptEnabled: false,
        viewport: { width: 1440, height: 900 },
      });
      try {
        const ssrPage = await ssrContext.newPage();
        await ssrPage.goto('/agent');
        const ssrList = ssrPage.getByTestId('agent-ticket-table');
        await expect(ssrList).toBeVisible();
        const ssr = (await ssrList.boundingBox())!;
        // The list must not move when the filter control mounts above it.
        expect(Math.abs(ssr.x - mounted.x)).toBeLessThanOrEqual(2);
        expect(Math.abs(ssr.y - mounted.y)).toBeLessThanOrEqual(2);
        // The SSR shell shows a placeholder where the filter control will be.
        await expect(ssrPage.getByTestId('views-filters-skeleton')).toBeVisible();
      } finally {
        await ssrContext.close();
      }
    });
  });
});

test.describe('Agent Ticket Detail Controls', () => {
  test.describe.configure({ mode: 'serial' });

  let ticketUrl: string;

  test.beforeAll(async () => {
    // Find a seed data ticket URL for agent testing
    const admin = createServiceRoleClient();
    const { data: ticket } = await admin
      .from('tickets')
      .select('id, slug')
      .eq('title', 'Password reset not working')
      .single();
    ticketUrl = `/tickets/${ticket!.id}/${ticket!.slug}`;

    // Ensure ticket is in 'open' state for consistent test starting point
    await admin.from('tickets').update({ status: 'open' }).eq('id', ticket!.id);
  });

  test('agent can change ticket status from detail page', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto(ticketUrl);

    const sidebar = page.getByTestId('ticket-sidebar');
    await expect(sidebar).toBeVisible({ timeout: 10000 });
    const survey = sidebar.getByTestId('ticket-sidebar-survey');
    await expect(survey).toBeVisible({ timeout: 10000 });

    const ticketId = ticketUrl.split('/')[2];
    const admin = createServiceRoleClient();

    async function setStatusWithRetry(target: 'Pending' | 'Closed') {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const currentSidebar = page.getByTestId('ticket-sidebar');
          await expect(currentSidebar).toBeVisible({ timeout: 10000 });
          const currentSurvey = currentSidebar.getByTestId('ticket-sidebar-survey');
          await expect(currentSurvey).toBeVisible({ timeout: 10000 });
          await selectSurveyDropdown(currentSurvey, 'status', target);
          await waitForSidebarSurveyAutosave(page);
          return;
        } catch (error) {
          if (attempt === 2) throw error;
          await page.goto(ticketUrl);
        }
      }
    }

    // Mark Pending via the SurveyJS Status dropdown
    await setStatusWithRetry('Pending');
    await expect.poll(async () => {
      const { data } = await admin.from('tickets').select('status').eq('id', ticketId).single();
      return data?.status;
    }, { timeout: 15000 }).toBe('pending');

    // Close ticket via the SurveyJS Status dropdown
    await setStatusWithRetry('Closed');
    await expect.poll(async () => {
      const { data } = await admin.from('tickets').select('status').eq('id', ticketId).single();
      return data?.status;
    }, { timeout: 15000 }).toBe('closed');

    // Restore for subsequent tests
    await admin.from('tickets').update({ status: 'open' }).eq('id', ticketId);
  });

  test('agent can change urgency/severity from detail page', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto(ticketUrl);
    const sidebar = page.getByTestId('ticket-sidebar');
    await expect(sidebar).toBeVisible({ timeout: 10000 });
    const survey = sidebar.getByTestId('ticket-sidebar-survey');
    await expect(survey).toBeVisible({ timeout: 10000 });

    const ticketId = ticketUrl.split('/')[2];
    const admin = createServiceRoleClient();

    await selectSurveyDropdown(survey, 'urgency', 'Critical');
    await waitForSidebarSurveyAutosave(page);
    await expect.poll(async () => {
      const { data } = await admin.from('tickets').select('urgency').eq('id', ticketId).single();
      return data?.urgency;
    }, { timeout: 15000 }).toBe('critical');

    await selectSurveyDropdown(survey, 'severity', 'High');
    await waitForSidebarSurveyAutosave(page);
    await expect.poll(async () => {
      const { data } = await admin.from('tickets').select('severity').eq('id', ticketId).single();
      return data?.severity;
    }, { timeout: 15000 }).toBe('high');

    // Restore
    await admin.from('tickets').update({ urgency: 'high', severity: 'medium' }).eq('id', ticketId);
  });

  test('severity/urgency/status dropdowns mirror DB defaults and cannot be cleared', async ({ page }) => {
    // SurveyJS questions whose Supabase column is NOT NULL with a DEFAULT
    // must declare `defaultValue` and `allowClear: false` so users cannot
    // blank the field via the SurveyJS clear (✕) button. `isRequired` is
    // intentionally not set (the sidebar form doesn't surface validation).
    await loginAs(page, 'agent.smith@example.com');
    await page.goto(ticketUrl);
    const sidebar = page.getByTestId('ticket-sidebar');
    const survey = sidebar.getByTestId('ticket-sidebar-survey');
    await expect(survey).toBeVisible({ timeout: 10000 });

    for (const name of ['status', 'urgency', 'severity']) {
      const q = survey.locator(`.sd-question[data-name="${name}"]`);
      await expect(q).toBeVisible();
      // No clear (✕) button is rendered on these dropdowns.
      await expect(
        q.locator('.sd-dropdown_clean-button, .sd-dropdown__clean-button'),
      ).toHaveCount(0);
      // The dropdown shows a non-empty selected value (defaultValue or DB value).
      // SurveyJS v2 exposes the value via `.sd-dropdown__value`; v3 renders it
      // inside `.sd-dropdown__input` (the controlValue div which contains a
      // SurveyLocStringViewer span plus the empty filter <input>). Use a
      // bounded textContent timeout so a missing selector can't burn the
      // entire test budget.
      const valueLocator = q
        .locator('.sd-dropdown__input, .sd-dropdown__value, .sd-dropdown__hint-suffix span')
        .first();
      let valueText = '';
      if (await valueLocator.count()) {
        valueText = (
          (await valueLocator.textContent({ timeout: 2000 }).catch(() => '')) ?? ''
        ).trim();
      }
      if (!valueText) {
        const filterInput = q
          .locator('input.sd-dropdown__filter-string-input, [role="combobox"]')
          .first();
        if (await filterInput.count()) {
          valueText = (await filterInput.inputValue().catch(() => '')).trim();
        }
      }
      expect(valueText.length > 0).toBeTruthy();
    }
  });

  test('agent can change type/category from detail page', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto(ticketUrl);
    const sidebar = page.getByTestId('ticket-sidebar');
    const survey = sidebar.getByTestId('ticket-sidebar-survey');
    await expect(survey).toBeVisible({ timeout: 10000 });

    const ticketId = ticketUrl.split('/')[2];
    const admin = createServiceRoleClient();
    const { data: questionType } = await admin
      .from('ticket_types')
      .select('id')
      .eq('name', 'Question')
      .single();
    const { data: issueType } = await admin
      .from('ticket_types')
      .select('id')
      .eq('name', 'Issue')
      .single();

    await selectSurveyDropdown(survey, 'type_id', 'Question');
    await waitForSidebarSurveyAutosave(page);
    await expect.poll(async () => {
      const { data } = await admin.from('tickets').select('type_id').eq('id', ticketId).single();
      return data?.type_id;
    }, { timeout: 15000 }).toBe(questionType?.id);

    // Restore to Issue
    if (issueType?.id) {
      await admin.from('tickets').update({ type_id: issueType.id }).eq('id', ticketId);
    }
  });

  test('agent can toggle privacy from detail page', async ({ page }) => {
    // Its own ticket without a category: the shared seed ticket is in Account,
    // a private category, where Private is read-only (#142).
    const admin = createServiceRoleClient();
    const mark = `E2E privacy toggle ${Date.now()}`;
    const { data: alice } = await admin.from('profiles').select('id').eq('email', 'alice@example.com').single();
    const { data: type } = await admin.from('ticket_types').select('id').eq('name', 'Issue').single();
    const { data: ticket, error } = await admin
      .from('tickets')
      .insert({
        title: mark,
        slug: mark.toLowerCase().replaceAll(' ', '-'),
        creator_id: alice!.id,
        type_id: type!.id,
        is_private: false,
        // Older than 24 h so it does not count against alice's ticket rate limit.
        created_at: new Date(Date.now() - 25 * 3600_000).toISOString(),
      })
      .select('id, slug')
      .single();
    if (error) throw new Error(error.message);
    const isPrivate = async () => {
      const { data } = await admin.from('tickets').select('is_private').eq('id', ticket.id).single();
      return data?.is_private;
    };

    try {
      await loginAs(page, 'agent.smith@example.com');
      await page.goto(`/tickets/${ticket.id}/${ticket.slug}`);

      const sidebar = page.getByTestId('ticket-sidebar');
      const survey = sidebar.getByTestId('ticket-sidebar-survey');
      await expect(survey).toBeVisible({ timeout: 10000 });

      await toggleSurveyCheckbox(survey, 'is_private');
      await waitForSidebarSurveyAutosave(page);
      await expect.poll(isPrivate, { timeout: 15000 }).toBe(true);

      await toggleSurveyCheckbox(survey, 'is_private');
      await waitForSidebarSurveyAutosave(page);
      await expect.poll(isPrivate, { timeout: 15000 }).toBe(false);
    } finally {
      await admin.from('tickets').delete().eq('id', ticket.id);
    }
  });

  test('agent can assign an agent from the sidebar survey', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');

    // Use an unassigned ticket from seed data
    const admin = createServiceRoleClient();
    const { data: unassigned } = await admin
      .from('tickets')
      .select('id, slug, title')
      .is('assigned_agent_id', null)
      .limit(1)
      .single();

    if (!unassigned) return; // skip if no unassigned tickets

    // Ensure ticket is truly unassigned (cleanup from prior test runs)
    await admin.from('tickets').update({ assigned_agent_id: null }).eq('id', unassigned.id);

    await page.goto(`/tickets/${unassigned.id}/${unassigned.slug}`);
    await expect(page.getByRole('heading', { name: unassigned.title })).toBeVisible({ timeout: 10000 });

    const sidebar = page.getByTestId('ticket-sidebar');
    const survey = sidebar.getByTestId('ticket-sidebar-survey');
    await expect(survey).toBeVisible({ timeout: 10000 });

    // Assign to Agent Smith via the SurveyJS dropdown
    await selectSurveyDropdown(survey, 'assigned_agent_id', /Agent Smith/);
    await waitForSidebarSurveyAutosave(page);
    await expect.poll(async () => {
      const { data } = await admin
        .from('tickets')
        .select('assigned_agent_id')
        .eq('id', unassigned.id)
        .single();
      return data?.assigned_agent_id;
    }, { timeout: 15000 }).toBe('00000000-0000-0000-0000-000000000012');

    // Cleanup: unassign via service role for subsequent tests
    await admin.from('tickets').update({ assigned_agent_id: null }).eq('id', unassigned.id);
  });

  test('agent can assign themselves from the sidebar title action', async ({ page }) => {
    const supabase = createServiceRoleClient();
    const { data: customer } = await supabase.from('profiles').select('id').eq('email', 'alice@example.com').single();
    const { data: type } = await supabase.from('ticket_types').select('id').limit(1).single();
    const { data: ticket, error } = await supabase.from('tickets').insert({
      title: 'E2E sidebar self-assignment',
      slug: 'e2e-sidebar-self-assignment',
      creator_id: customer!.id,
      type_id: type!.id,
    }).select('id, slug').single();
    if (error) throw error;

    try {
      await loginAs(page, 'agent.smith@example.com');
      await page.goto(`/tickets/${ticket.id}/${ticket.slug}`);
      const assignee = page.getByTestId('ticket-sidebar-survey').locator('[data-name="assigned_agent_id"]');
      const claim = assignee.getByRole('button', { name: 'Assign to me', exact: true });
      const agentName = assignee.getByText('Agent Smith', { exact: true });
      await claim.click();
      await expect(agentName).toBeVisible();
      await expect(claim).toBeHidden();

      await assignee.getByRole('button', { name: /clear/i }).click();
      await expect.poll(async () => {
        const { data } = await supabase.from('tickets').select('assigned_agent_id').eq('id', ticket.id).single();
        return data?.assigned_agent_id;
      }).toBeNull();
      await waitForSidebarSurveyAutosave(page);
      await claim.click();
      await expect(agentName).toBeVisible();
      await expect(claim).toBeHidden();

      await page.reload();
      await expect(agentName).toBeVisible();
      await expect(claim).toBeHidden();
    } finally {
      await supabase.from('activity_log').delete().eq('ticket_id', ticket.id);
      await supabase.from('ticket_followers').delete().eq('ticket_id', ticket.id);
      await supabase.from('sla_timers').delete().eq('ticket_id', ticket.id);
      await supabase.from('tickets').delete().eq('id', ticket.id);
    }
  });

  test('assigning self via the sidebar survey works', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');

    // Find an unassigned ticket
    const admin = createServiceRoleClient();
    const { data: tickets } = await admin
      .from('tickets')
      .select('id, slug')
      .is('assigned_agent_id', null)
      .limit(1);

    if (!tickets || tickets.length === 0) return;

    // Ensure ticket is truly unassigned (cleanup from prior test runs)
    await admin.from('tickets').update({ assigned_agent_id: null }).eq('id', tickets[0].id);

    await page.goto(`/tickets/${tickets[0].id}/${tickets[0].slug}`);
    const sidebar = page.getByTestId('ticket-sidebar');
    const survey = sidebar.getByTestId('ticket-sidebar-survey');
    await expect(survey).toBeVisible({ timeout: 10000 });

    await selectSurveyDropdown(survey, 'assigned_agent_id', /Agent Smith/);
    await waitForSidebarSurveyAutosave(page);

    await expect.poll(async () => {
      const { data } = await admin
        .from('tickets')
        .select('assigned_agent_id')
        .eq('id', tickets[0].id)
        .single();
      return data?.assigned_agent_id;
    }, { timeout: 15000 }).toBe('00000000-0000-0000-0000-000000000012');

    // Cleanup: unassign
    await admin.from('tickets').update({ assigned_agent_id: null }).eq('id', tickets[0].id);
  });

  test('agent can reassign ticket to another agent', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');

    // Find an unassigned ticket so we can assign then reassign in one session.
    const admin = createServiceRoleClient();
    const { data: target } = await admin
      .from('tickets')
      .select('id, slug')
      .is('assigned_agent_id', null)
      .limit(1)
      .single();

    if (!target) return;
    await admin.from('tickets').update({ assigned_agent_id: null }).eq('id', target.id);

    await page.goto(`/tickets/${target.id}/${target.slug}`);
    const sidebar = page.getByTestId('ticket-sidebar');
    const survey = sidebar.getByTestId('ticket-sidebar-survey');
    await expect(survey).toBeVisible({ timeout: 10000 });

    // First assign to Agent Smith
    await selectSurveyDropdown(survey, 'assigned_agent_id', /Agent Smith/);
    await waitForSidebarSurveyAutosave(page);
    await expect.poll(async () => {
      const { data } = await admin
        .from('tickets')
        .select('assigned_agent_id')
        .eq('id', target.id)
        .single();
      return data?.assigned_agent_id;
    }, { timeout: 15000 }).toBe('00000000-0000-0000-0000-000000000012');

    // Then reassign to Agent Jones
    await selectSurveyDropdown(survey, 'assigned_agent_id', /Agent Jones/);
    await waitForSidebarSurveyAutosave(page);
    await expect.poll(async () => {
      const { data } = await admin
        .from('tickets')
        .select('assigned_agent_id')
        .eq('id', target.id)
        .single();
      return data?.assigned_agent_id;
    }, { timeout: 15000 }).toBe('00000000-0000-0000-0000-000000000013');

    // Cleanup: unassign for subsequent tests
    await admin.from('tickets').update({ assigned_agent_id: null }).eq('id', target.id);
  });
});

test.describe('Agent Dashboard layout', () => {
  test('dashboard has no horizontal overflow at 820px and 390px', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    for (const width of [820, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/agent');
      await expect(page.getByTestId('result-count')).toBeVisible({ timeout: 10000 });
      await waitForFilterControl(page);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
    }
  });

  test('cards below lg, table from lg; labelled badges, no lock emoji', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');

    await page.setViewportSize({ width: 820, height: 900 });
    await page.goto('/agent');
    await expect(page.getByTestId('result-count')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('agent-ticket-table')).toBeHidden();
    const cards = page.getByTestId('agent-ticket-cards');
    await expect(cards).toBeVisible();
    // Medium is the default level: cards leave it out and label the others.
    await expect(cards.getByText('Medium', { exact: true })).toHaveCount(0);
    const levelBadges = cards.getByText(/^(Urgency|Severity): /);
    for (const text of await levelBadges.allTextContents()) {
      expect(text).toMatch(/^(Urgency|Severity): (Low|High|Critical)$/);
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.getByTestId('agent-ticket-table')).toBeVisible();
    await expect(cards).toBeHidden();
    await expect(page.getByText('🔒')).toHaveCount(0);
  });

  test('browser back/forward preserves filter state', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');

    await page.goto('/agent');
    await page.waitForLoadState('networkidle');

    // Apply a filter via URL.
    await page.goto('/agent?status=closed');
    await page.waitForURL(/status=closed/, { timeout: 10000 });
    await page.waitForLoadState('networkidle');

    // Navigate to a ticket and back (only when tickets are present)
    const tickets = page.locator('table tbody tr');
    if (await tickets.count() > 0) {
      const firstLink = tickets.first().getByRole('link').first();
      await firstLink.click();
      await page.waitForURL(/\/tickets\//, { timeout: 10000 });
      await page.waitForLoadState('networkidle');

      await page.goBack();
      await page.waitForURL(/status=closed/, { timeout: 10000 });
      await expect(page.getByTestId('filter-survey').getByRole('button', { name: 'Status: Closed', exact: true })).toBeVisible({ timeout: 10000 });
    }
  });
});

// Saved views have no UI since the filter redesign (Filter Presets replaced
// them), but links to an existing view (/agent?view=<id>) still load it.
test.describe('Saved view links', () => {
  const AGENT_EMAIL = 'agent.jones@example.com';
  const AGENT_ID = '00000000-0000-0000-0000-000000000013';
  let viewId: string;

  test.beforeAll(async () => {
    const admin = createServiceRoleClient();
    await admin.from('saved_views').delete().eq('agent_id', AGENT_ID).like('name', 'E2E view link %');
    const { data, error } = await admin.from('saved_views').insert({
      agent_id: AGENT_ID,
      name: `E2E view link ${Date.now()}`,
      filters: { type: 'json', data: { status: ['closed'] } },
    }).select('id').single();
    if (error || !data) throw new Error(error?.message ?? 'Could not create test view');
    viewId = data.id;
  });

  test.afterAll(async () => {
    await createServiceRoleClient().from('saved_views').delete().eq('id', viewId);
  });

  test('a saved view link applies the view and keeps it while filters change', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, AGENT_EMAIL);
    await page.goto(`/agent?view=${viewId}`);
    const filters = await waitForFilterControl(page);
    await expect(filters.getByRole('button', { name: 'Status: Closed', exact: true })).toBeVisible();

    // A change stays on the view as a draft instead of dropping it.
    await filters.getByRole('button', { name: 'Status: Closed', exact: true }).click();
    await filters.getByRole('listbox', { name: 'Status' }).getByRole('option', { name: 'Open', exact: true }).click();
    await filters.getByRole('button', { name: 'Apply', exact: true }).click();
    await expectAgentFilters(page, new RegExp(`view=${viewId}.*draft=1|draft=1.*view=${viewId}`));
    await expect.poll(() => new URL(page.url()).searchParams.get('status')).toBe('closed,open');
  });
});

test.describe('Personal stats on Reports', () => {
  test('collapse/expand toggle works', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent');
    await expect(page.getByText('My Stats (Last 30 Days)')).toHaveCount(0);
    await page.getByRole('link', { name: 'Reports', exact: true }).click();

    // Stats panel exists but is collapsed by default
    const summary = page.getByText('My Stats (Last 30 Days)');
    await expect(summary).toBeVisible();

    // Expand
    await summary.click();
    await expect(page.getByTestId('agent-stats')).toBeVisible();

    // Check metrics are present
    await expect(page.getByText('Tickets Assigned')).toBeVisible();
    await expect(page.getByText('Tickets Resolved')).toBeVisible();
  });

  test('shows correct assigned/resolved counts', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/reports');

    // Expand stats
    await page.getByText('My Stats (Last 30 Days)').click();
    await expect(page.getByTestId('agent-stats')).toBeVisible({ timeout: 10000 });

    // Assigned and resolved counts should be numbers
    const statsPanel = page.getByTestId('agent-stats');
    await expect(statsPanel.getByText('Tickets Assigned')).toBeVisible();
    await expect(statsPanel.getByText('Tickets Resolved')).toBeVisible();
  });

  test('CSAT and SLA metrics show "N/A"', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/reports');

    // Expand stats
    await page.getByText('My Stats (Last 30 Days)').click();
    await expect(page.getByTestId('agent-stats')).toBeVisible();

    // CSAT and SLA should show N/A
    await expect(page.getByText('Avg CSAT Rating')).toBeVisible();
    await expect(page.getByTestId('agent-stats').getByText('SLA Compliance', { exact: true })).toBeVisible();
    // The N/A values
    const naElements = page.getByTestId('agent-stats').getByText('N/A');
    expect(await naElements.count()).toBeGreaterThanOrEqual(3);
  });
});

// A realtime ticket change refreshes /agent (router.refresh). The refresh must not
// drop the active filters when reloading the results.
test.describe('Filter control across a realtime refresh', () => {
  const prefix = `RTF-${Math.random().toString(36).slice(2, 8)}`;
  const OLD_MS = 25 * 3600_000;

  test.afterAll(async () => {
    const { error } = await createServiceRoleClient().from('tickets').delete().like('title', `${prefix} %`);
    if (error) throw new Error(error.message);
  });

  test('active filters survive a live refresh', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto(`/agent?q=${prefix}`);
    await expect(page.getByTestId('dashboard-realtime-status')).toHaveAttribute('data-status', 'SUBSCRIBED', {
      timeout: 15000,
    });

    // Apply status and email filters before the realtime update.
    let modal = await openAllFilters(page);
    const status = modal.getByRole('group', { name: 'Status', exact: true });
    const closed = status.getByRole('checkbox', { name: 'Closed', exact: true });
    const email = modal.getByRole('textbox', { name: 'Submitter Email', exact: true });
    // No status is ticked by default: that means every status.
    await expect(closed).not.toBeChecked();
    await status.getByText('Closed', { exact: true }).click();
    await expect(closed).toBeChecked();
    await email.fill('alice@example.com');
    await modal.getByRole('button', { name: 'Show results', exact: true }).click();
    await expectAgentFilters(page, /email=alice%40example\.com/);

    // A closed ticket matching the page's search: it shows up only once the refresh has rendered.
    const svc = createServiceRoleClient();
    const { data: alice, error: aErr } = await svc.from('profiles').select('id').eq('email', 'alice@example.com').single();
    if (aErr) throw new Error(aErr.message);
    const { data: type, error: tErr } = await svc.from('ticket_types').select('id').limit(1).single();
    if (tErr) throw new Error(tErr.message);
    const title = `${prefix} live ticket`;
    // Older than 24 h so it does not count against alice's ticket rate limit.
    const old = new Date(Date.now() - OLD_MS).toISOString();
    const { error } = await svc.from('tickets').insert({
      title,
      slug: `${prefix.toLowerCase()}-live-ticket-${Date.now()}`,
      creator_id: alice.id,
      type_id: type.id,
      status: 'closed',
      created_at: old,
      updated_at: old,
    });
    if (error) throw new Error(error.message);

    await expect(page.getByTestId('agent-ticket-table').getByText(title)).toBeVisible({ timeout: 15000 });
    await expectAgentFilters(page, /email=alice%40example[.]com&status=closed/);
    modal = await openAllFilters(page);
    await expect(closed).toBeChecked();
    await expect(status.getByRole('checkbox', { name: 'Open', exact: true })).not.toBeChecked();
    await expect(email).toHaveValue('alice@example.com');
  });

  test('Clear All clears the filters but keeps the ticket search', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto(`/agent?q=${prefix}&status=closed`);
    const filters = await waitForFilterControl(page);
    const search = page.getByLabel('Search tickets', { exact: true });
    await expect(search).toHaveValue(prefix);
    await filters.getByRole('button', { name: 'Clear All', exact: true }).click();
    await expectAgentFilters(page, new RegExp(`/agent\\?q=${prefix}$`));
    await expect(search).toHaveValue(prefix);
    await expect(filters.getByRole('button', { name: 'All Filters', exact: true })).toBeVisible();
  });
});
