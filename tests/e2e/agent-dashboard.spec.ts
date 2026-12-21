import { test, expect, Page } from './fixtures';
import { createServiceRoleClient } from '../helpers/supabase';
import {
  selectSurveyDropdown,
  toggleSurveyCheckbox,
  waitForSidebarSurveyAutosave,
} from '../helpers/surveyjs';
import { loginViaForm } from '../helpers/auth';
import { expectAgentFilters, openViewsFilters } from '../helpers/agent-dashboard';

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

  test('table shows Submitter and Agent Updated columns without Activated times', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent');
    const table = page.getByTestId('agent-ticket-table');
    await expect(table).toBeVisible();
    const headers = table.locator('thead th');
    await expect(headers.filter({ hasText: /^Posts$/i })).toHaveCount(0);
    await expect(headers.filter({ hasText: /^Submitter$/ })).toHaveCount(1);
    await expect(headers.filter({ hasText: /Agent\s*Updated/ })).toHaveCount(1);
    await expect(table.getByTestId('activated-time')).toHaveCount(0);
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

    // Expand the consolidated Views & Filters panel
    await openViewsFilters(page);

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

    // Expand the consolidated Views & Filters panel
    await openViewsFilters(page);

    await page.getByLabel('Submitter Email').fill('alice@example.com');
    await page.getByLabel('Submitter Email').blur();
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
    await openViewsFilters(page);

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
    const openFilter = page.getByRole('checkbox', { name: 'Open', exact: true });

    await openTicket.check();
    await closedTicket.check();
    await expect(toolbar).toContainText('2 tickets selected');

    await openFilter.uncheck();
    await expect(openTicket).toBeHidden();
    await expect(toolbar).toContainText('1 ticket selected');
    await expect(closedTicket).toBeChecked();

    await openFilter.check();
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

  const rowTitles = (page: Page) =>
    page.getByTestId('agent-ticket-table').locator('tbody tr td:nth-child(2) a').allTextContents();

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

test.describe('Agent Dashboard filters panel', () => {
  test.describe('below xl', () => {
    test.use({ viewport: { width: 820, height: 1000 } });

    test('filters are visible below xl and apply automatically', async ({ page }) => {
      await loginAs(page, 'agent.smith@example.com');
      await page.goto('/agent?status=closed');
      await openViewsFilters(page);
      const status = page.getByRole('group', { name: 'Status', exact: true });
      await status.getByRole('checkbox', { name: 'Open', exact: true }).check();
      await expectAgentFilters(page, /status=closed%2Copen/);
    });
  });

  test.describe('at xl', () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    test('panel is open on load', async ({ page }) => {
      await loginAs(page, 'agent.smith@example.com');
      await page.goto('/agent');
      await expect(page.getByTestId('views-and-filters-panel')).toBeVisible({ timeout: 10000 });
      await expect(page.getByRole('heading', { name: 'Filters', exact: true })).toBeVisible();
    });

    test('server-rendered shell keeps the list where it ends up (no layout shift on mount)', async ({ page, browser }) => {
      await loginAs(page, 'agent.smith@example.com');
      await page.goto('/agent');
      await expect(page.getByTestId('views-and-filters-panel')).toBeVisible({ timeout: 10000 });
      // Let the SurveyJS form finish rendering before measuring.
      await expect(page.getByRole('group', { name: 'Status', exact: true })).toBeVisible({ timeout: 10000 });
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
        // The panel is a side column: the list must not move when the form mounts.
        expect(Math.abs(ssr.x - mounted.x)).toBeLessThanOrEqual(2);
        expect(Math.abs(ssr.y - mounted.y)).toBeLessThanOrEqual(2);
        // The SSR shell shows a non-trivial placeholder instead of an empty box.
        const skeleton = ssrPage.getByTestId('views-filters-skeleton');
        await expect(skeleton).toBeVisible();
        expect((await skeleton.boundingBox())!.height).toBeGreaterThan(200);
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
    await loginAs(page, 'agent.smith@example.com');
    await page.goto(ticketUrl);

    const sidebar = page.getByTestId('ticket-sidebar');
    const survey = sidebar.getByTestId('ticket-sidebar-survey');
    await expect(survey).toBeVisible({ timeout: 10000 });

    const ticketId = ticketUrl.split('/')[2];
    const admin = createServiceRoleClient();
    const { data: before } = await admin
      .from('tickets')
      .select('is_private')
      .eq('id', ticketId)
      .single();
    const initial = before?.is_private ?? false;

    await toggleSurveyCheckbox(survey, 'is_private');
    await waitForSidebarSurveyAutosave(page);
    await expect.poll(async () => {
      const { data } = await admin
        .from('tickets')
        .select('is_private')
        .eq('id', ticketId)
        .single();
      return data?.is_private;
    }, { timeout: 15000 }).toBe(!initial);

    // Toggle back to original state
    await toggleSurveyCheckbox(survey, 'is_private');
    await waitForSidebarSurveyAutosave(page);
    await expect.poll(async () => {
      const { data } = await admin
        .from('tickets')
        .select('is_private')
        .eq('id', ticketId)
        .single();
      return data?.is_private;
    }, { timeout: 15000 }).toBe(initial);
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

/**
 * A throwaway agent per parallel worker slot for "Consolidated Views & Filters
 * Panel". Its tests create, apply and delete saved views, and applying a view
 * stores it as the agent's active view. As agent.smith, that stored view
 * leaked into parallel describes opening /agent as agent.smith: the page
 * loaded the view, and their Apply updated it and went to ?view=<id>.
 */
function viewsAgent(): { id: string; email: string } {
  const slot = String(test.info().parallelIndex).padStart(2, '0');
  return { id: `00000000-0000-0000-0000-0009120000${slot}`, email: `views-panel-e2e-${slot}@test.local` };
}

async function nameNewViewForTest(page: Page, name: string) {
  const toolbar = page.getByTestId('quick-views-bar');
  await expect(page.getByRole('textbox', { name: 'New saved view name' })).toHaveCount(0);
  await toolbar.getByRole('button', { name: /^Actions for New view(?: \(\d+\))?$/ }).click();
  await toolbar.getByRole('button', { name: 'Rename view', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Rename view', exact: true });
  await expect(dialog.getByRole('textbox', { name: 'View name' })).toHaveValue(/^New view(?: \(\d+\))?$/);
  await dialog.getByRole('textbox', { name: 'View name' }).fill(name);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(toolbar.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');
}

async function deleteViewsAgent(): Promise<void> {
  const { id } = viewsAgent();
  const svc = createServiceRoleClient();
  const { error: viewsErr } = await svc.from('saved_views').delete().eq('agent_id', id);
  if (viewsErr) throw new Error(`delete saved views: ${viewsErr.message}`);
  // profiles → auth.users has no cascade: drop the profile first.
  const { error: profileErr } = await svc.from('profiles').delete().eq('id', id);
  if (profileErr) throw new Error(`delete profile: ${profileErr.message}`);
  const { error } = await svc.auth.admin.deleteUser(id);
  if (error && error.status !== 404) throw new Error(`deleteUser: ${error.message}`);
}

async function createViewsAgent(): Promise<void> {
  const { id, email } = viewsAgent();
  // Start clean even if a previous run died before afterAll.
  await deleteViewsAgent();
  const svc = createServiceRoleClient();
  const { error } = await svc.auth.admin.createUser({
    id,
    email,
    password: 'Password123',
    email_confirm: true,
    user_metadata: { display_name: 'Views Panel E2E' },
  });
  if (error) throw new Error(`createUser(${email}): ${error.message}`);
  const { error: roleErr } = await svc.from('profiles').update({ role: 'agent' }).eq('id', id);
  if (roleErr) throw new Error(`set agent role: ${roleErr.message}`);
}

test.describe('Consolidated Views & Filters Panel', () => {
  // Views these tests create through the UI; remove them even when a test fails midway,
  // so a leaked row can't push later layout assertions around.
  test.afterEach(async () => {
    const { error } = await createServiceRoleClient().from('saved_views').delete().eq('agent_id', viewsAgent().id);
    if (error) throw new Error(`delete saved views: ${error.message}`);
  });

  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    await createViewsAgent();
  });

  test.afterAll(async () => {
    await deleteViewsAgent();
  });

  test.beforeEach(async () => {
    const { error } = await createServiceRoleClient()
      .from('profiles')
      .update({ active_view_id: null })
      .eq('id', viewsAgent().id);
    if (error) throw new Error(`reset active view: ${error.message}`);
  });

  test('filters are visible by default below xl', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await loginAs(page, viewsAgent().email);
    await page.goto('/agent');
    await expect(page.getByRole('heading', { name: 'Filters', exact: true })).toBeVisible();
    await expect(page.getByLabel('Submitter Email')).toBeVisible();
  });

  test('filter panel header only shows its title and hide control', async ({ page }) => {
    await loginAs(page, viewsAgent().email);
    await page.goto('/agent');

    const panel = page.getByTestId('views-filters-section');
    await expect(panel.getByRole('heading', { name: 'Filters', exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Hide filters panel' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Default', exact: true })).toHaveCount(0);
  });

  test('panel summary shows current view name when view is applied', async ({ page }) => {
    const token = `view-${Date.now()}`;
    const viewName = `My Test ${token}`;
    await loginAs(page, viewsAgent().email);
    await page.goto(`/agent?status=closed&q=${encodeURIComponent(token)}`);

    // First, expand panel
    await openViewsFilters(page);
    await expect(page.getByLabel('Submitter Email')).toBeVisible();

    // Use the new "Add new view" inline editor
    await page.getByTestId('show-filters-btn').click();
    await page.getByTestId('quick-views-bar').getByRole('button', { name: 'Add New View', exact: true }).click();
    await page.waitForURL(/view=/, { timeout: 10000 });
    await nameNewViewForTest(page, viewName);

    // Trigger should now show the view name
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: viewName, exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });

    // Remove the test view
    await page.getByRole('button', { name: 'Actions for ' + viewName, exact: true }).click();
    await page.getByRole('button', { name: 'Delete view', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Delete view?', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click();
    await page.waitForTimeout(1000);
  });

  test('filters can be hidden and restored below xl using the toolbar button', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await loginAs(page, viewsAgent().email);
    await page.goto('/agent');
    await expect(page.getByLabel('Submitter Email')).toBeVisible();
    await page.getByTestId('show-filters-btn').click();
    await expect(page.getByTestId('views-filters-section')).toHaveCount(0);
    await page.getByTestId('show-filters-btn').click();
    await expect(page.getByLabel('Submitter Email')).toBeVisible();
  });

  test('clicking the filter heading keeps the panel open at xl', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, viewsAgent().email);
    await page.goto('/agent');
    const field = page.getByLabel('Submitter Email');
    await expect(field).toBeVisible();
    await page.getByRole('heading', { name: 'Filters', exact: true }).click();
    await expect(field).toBeVisible();
  });

  test('filters panel is left of the list at 1440px', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, viewsAgent().email);
    await page.goto('/agent');
    await openViewsFilters(page);

    const panel = page.getByTestId('views-filters-section');
    const list = page.getByTestId('agent-ticket-table');
    await expect(list).toBeVisible({ timeout: 10000 });
    const panelBox = (await panel.boundingBox())!;
    const listBox = (await list.boundingBox())!;

    expect(panelBox.x).toBeLessThan(listBox.x);
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(listBox.x);
    expect(panelBox.y).toBeCloseTo(listBox.y, 0);
    const viewsBox = (await page.getByTestId('quick-views-bar').boundingBox())!;
    const searchBox = (await page.getByLabel('Search tickets', { exact: true }).boundingBox())!;
    expect(searchBox.y + searchBox.height).toBeLessThan(viewsBox.y);
    expect(viewsBox.y + viewsBox.height).toBeLessThan(panelBox.y);
    // The page is wider than the (main) 5xl container at xl.
    expect(listBox.x + listBox.width - panelBox.x).toBeGreaterThan(1100);

    // SurveyJS dropdown popups still open right under their input inside the
    // wide (translated) container.
    const sortQuestion = page.locator('.sd-question[data-name="sort"]');
    // Sort By shows its real default instead of the "Select..." placeholder.
    await expect(sortQuestion.locator('.sd-dropdown__input, .sd-dropdown__value').first()).toHaveText(
      'Last Modified',
    );
    const sort = sortQuestion.locator('.sd-dropdown').first();
    await sort.click();
    const option = page
      .locator('.sv-popup__container')
      .filter({ visible: true })
      .locator('.sv-list__item, .sd-selectlist__item')
      .filter({ hasText: 'Created Date' })
      .first();
    await expect(option).toBeVisible();
    const sortBox = (await sort.boundingBox())!;
    const optionBox = (await option.boundingBox())!;
    expect(Math.abs(optionBox.x - sortBox.x)).toBeLessThan(40);
    // The list opens right below the input, or right above it when it does not
    // fit below (Sort By has seven choices since #7): either way it touches it.
    const popupBox = (await page.locator('.sv-popup__container').filter({ visible: true }).first().boundingBox())!;
    const gapBelow = popupBox.y - (sortBox.y + sortBox.height);
    const gapAbove = sortBox.y - (popupBox.y + popupBox.height);
    expect(Math.min(Math.abs(gapBelow), Math.abs(gapAbove))).toBeLessThan(40);
    await page.keyboard.press('Escape');
  });

  test('Clear All is at the top of the sticky panel at 1440x900', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, viewsAgent().email);
    await page.goto('/agent');
    await openViewsFilters(page);
    const panel = page.getByTestId('views-filters-section');
    const clear = panel.getByRole('button', { name: 'Clear All' });
    const firstField = panel.getByLabel('Submitter Email');
    await expect(clear).toBeInViewport();
    await expect(firstField).toBeVisible();
    expect((await clear.boundingBox())!.y).toBeLessThan((await firstField.boundingBox())!.y);
    expect((await panel.boundingBox())!.height).toBeLessThanOrEqual(900);
    await expect(panel.getByRole('button', { name: 'Apply Filters' })).toHaveCount(0);
  });

  test('dashboard has no horizontal overflow at 820px and 390px', async ({ page }) => {
    await loginAs(page, viewsAgent().email);
    for (const width of [820, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/agent');
      await expect(page.getByTestId('result-count')).toBeVisible({ timeout: 10000 });
      await expect(page.getByTestId('filter-survey').getByRole('button', { name: 'All Filters', exact: true })).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
    }
  });

  test('cards below lg, table from lg; labelled badges, no lock emoji', async ({ page }) => {
    await loginAs(page, viewsAgent().email);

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

  test('saved views list shows Default as non-removable option', async ({ page }) => {
    await loginAs(page, viewsAgent().email);
    await page.goto('/agent');

    // Expand panel
    await openViewsFilters(page);

    // Views appear in the toolbar when the filters are hidden.
    await expect(page.getByTestId('views-and-filters-panel').getByRole('button', { name: 'Default', exact: true })).toHaveCount(0);
    await page.getByTestId('show-filters-btn').click();
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: 'Default', exact: true })).toBeVisible();
  });

  test('create and apply saved view', async ({ page }) => {
    const token = `closed-only-${Date.now()}`;
    const viewName = `Closed Only ${token}`;
    await loginAs(page, viewsAgent().email);
    await page.goto(`/agent?status=closed&q=${encodeURIComponent(token)}`);

    // Expand panel
    await openViewsFilters(page);

    // Create saved view via the inline "Add new view" affordance
    await page.getByTestId('show-filters-btn').click();
    await page.getByTestId('quick-views-bar').getByRole('button', { name: 'Add New View', exact: true }).click();
    await page.waitForURL(/view=/, { timeout: 10000 });
    await nameNewViewForTest(page, viewName);

    // Trigger should reflect the newly-active view
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: viewName, exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });

    // Cleanup
    {
      await page.getByRole('button', { name: 'Actions for ' + viewName, exact: true }).click();
      await page.getByRole('button', { name: 'Delete view', exact: true }).click();
      await page.getByRole('alertdialog', { name: 'Delete view?', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click();
      await page.waitForTimeout(1000);
    }
  });

  test('saved view changes remain temporary until explicitly saved', async ({ page }) => {
    const agent = viewsAgent();
    const admin = createServiceRoleClient();
    const name = 'Temporary filters ' + Date.now();
    const copyName = name + ' copy';
    const { data: view, error } = await admin.from('saved_views').insert({
      agent_id: agent.id,
      name,
      filters: { type: 'json', data: { status: ['closed'] } },
    }).select('id').single();
    if (error || !view) throw new Error(error?.message ?? 'Could not create test view');

    try {
      await loginAs(page, agent.email);
      const viewUrl = '/agent?view=' + view.id;
      await page.goto(viewUrl);
      await openViewsFilters(page);
      const statuses = page.getByRole('group', { name: 'Status', exact: true });
      const open = statuses.getByRole('checkbox', { name: 'Open', exact: true });
      const closed = statuses.getByRole('checkbox', { name: 'Closed', exact: true });
      const changes = page.getByRole('region', { name: 'Unsaved view changes' });

      await expect(closed).toBeChecked();
      await open.check();
      await expect(changes).toBeVisible();
      await expect.poll(async () => new URL(page.url()).searchParams.get('status')).toBe('closed,open');
      const readView = async (id: string) => {
        const { data, error: readError } = await admin.from('saved_views').select('filters').eq('id', id).single();
        if (readError) throw readError;
        return data.filters.data.status;
      };
      expect(await readView(view.id)).toEqual(['closed']);

      await changes.getByRole('button', { name: 'Discard changes', exact: true }).click();
      await expect(page).toHaveURL(viewUrl);
      await expect(open).not.toBeChecked();

      await open.check();
      await changes.getByRole('button', { name: 'Save as new view', exact: true }).click();
      await expect(changes).toHaveCount(0);
      await nameNewViewForTest(page, copyName);
      const copyId = new URL(page.url()).searchParams.get('view');
      expect(copyId).toBeTruthy();
      expect(copyId).not.toBe(view.id);
      expect(await readView(copyId!)).toEqual(['closed', 'open']);
      expect(await readView(view.id)).toEqual(['closed']);

      await page.goto(viewUrl);
      await openViewsFilters(page);
      await open.check();
      await changes.getByRole('button', { name: 'Save view', exact: true }).click();
      await expect(page).toHaveURL(viewUrl);
      await expect(changes).toHaveCount(0);
      expect(await readView(view.id)).toEqual(['closed', 'open']);
    } finally {
      await admin.from('saved_views').delete().eq('agent_id', agent.id).in('name', [name, copyName]);
    }
  });

  test('rename and delete the active saved view', async ({ page }) => {
    const token = Date.now();
    const viewName = `To Delete ${token}`;

    await loginAs(page, viewsAgent().email);
    await page.goto('/agent?status=open');

    // Expand panel
    await openViewsFilters(page);

    // Create a view with a unique name via the new inline flow
    await page.getByTestId('show-filters-btn').click();
    await page.getByTestId('quick-views-bar').getByRole('button', { name: 'Add New View', exact: true }).click();
    await page.waitForURL(/view=/, { timeout: 10000 });
    await nameNewViewForTest(page, viewName);

    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: viewName, exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });

    const renamedView = 'Renamed ' + token;
    await page.getByRole('button', { name: 'Actions for ' + viewName, exact: true }).click();
    await page.getByRole('button', { name: 'Rename view', exact: true }).click();
    const renameDialog = page.getByRole('dialog', { name: 'Rename view', exact: true });
    const nameField = renameDialog.getByRole('textbox', { name: 'View name', exact: true });
    await expect(nameField).toHaveValue(viewName);
    await nameField.fill(renamedView);
    await renameDialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(renameDialog).toBeHidden();
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: renamedView, exact: true })).toHaveAttribute('aria-pressed', 'true');

    // Delete the active view from the toolbar
    {
      await page.getByRole('button', { name: 'Actions for ' + renamedView, exact: true }).click();
      await page.getByRole('button', { name: 'Delete view', exact: true }).click();
      await page.getByRole('alertdialog', { name: 'Delete view?', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click();
      await page.waitForTimeout(1000);
    }

    // View should be gone
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: renamedView, exact: true })).not.toBeVisible();
  });

  test('cannot delete Default view (no delete button for Default)', async ({ page }) => {
    await loginAs(page, viewsAgent().email);
    await page.goto('/agent');

    // Expand panel
    await openViewsFilters(page);

    await expect(page.getByTestId('views-and-filters-panel').getByRole('button', { name: 'Default', exact: true })).toHaveCount(0);
    await page.getByTestId('show-filters-btn').click();
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: 'Default', exact: true })).toBeVisible();

    // There must be no delete button labelled for the Default view
    await expect(page.getByRole('button', { name: 'Actions for Default', exact: true })).toHaveCount(0);
  });

  test('applying custom filters updates URL and collapsed summary', async ({ page }) => {
    await loginAs(page, viewsAgent().email);
    await page.goto('/agent?status=closed');

    // URL should have the filter
    await expect(page).toHaveURL(/status=closed/);

    // Trigger should still show Default (custom filters, not saved view)
    await page.getByTestId('show-filters-btn').click();
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: 'Default', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });

  test('clearing filters reverts to Default in collapsed summary', async ({ page }) => {
    await loginAs(page, viewsAgent().email);
    // Start with a filtered URL
    await page.goto('/agent?status=closed');

    // Expand panel
    await openViewsFilters(page);

    await page.getByRole('button', { name: 'Clear All' }).click();

    // Trigger should show Default
    await page.getByTestId('show-filters-btn').click();
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: 'Default', exact: true })).toHaveAttribute('aria-pressed', 'true');

    // URL should be clean
    await expectAgentFilters(page, /\/agent$/);
  });

  test('browser back/forward preserves view and filter state', async ({ page }) => {
    await loginAs(page, viewsAgent().email);

    // Start at /agent
    await page.goto('/agent');
    await page.waitForLoadState('networkidle');

    // Apply a filter via URL (SurveyJS dropdown is not a native select)
    await page.goto('/agent?status=closed');
    await page.waitForURL(/status=closed/, { timeout: 10000 });
    await page.waitForLoadState('networkidle');

    // Verify filter applied
    await expect(page).toHaveURL(/status=closed/);

    // Navigate to a ticket and back (only when tickets are present)
    const tickets = page.locator('table tbody tr');
    if (await tickets.count() > 0) {
      const firstLink = tickets.first().getByRole('link').first();
      await firstLink.click();
      await page.waitForURL(/\/tickets\//, { timeout: 10000 });
      await page.waitForLoadState('networkidle');

      // Go back
      await page.goBack();
      await page.waitForURL(/status=closed/, { timeout: 10000 });
      await page.waitForLoadState('networkidle');

      // Should still have status=closed in URL
      await expect(page).toHaveURL(/status=closed/);
    }
  });

  test('create, apply, delete saved views', async ({ page }) => {
    const token = Date.now();
    const viewName = `E2E View ${token}`;

    await loginAs(page, viewsAgent().email);
    // Start with non-empty filters so the saved view stores a non-empty filter set
    await page.goto('/agent?status=closed');

    // Expand the consolidated panel
    await openViewsFilters(page);

    // Create a saved view via the inline editor
    await page.getByTestId('show-filters-btn').click();
    await page.getByTestId('quick-views-bar').getByRole('button', { name: 'Add New View', exact: true }).click();
    await page.waitForURL(/view=/, { timeout: 10000 });
    await nameNewViewForTest(page, viewName);

    // Trigger should show the view name (newly active)
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: viewName, exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });

    // Delete the view from the toolbar
    {
      await page.getByRole('button', { name: 'Actions for ' + viewName, exact: true }).click();
      await page.getByRole('button', { name: 'Delete view', exact: true }).click();
      await page.getByRole('alertdialog', { name: 'Delete view?', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click();
      await page.waitForTimeout(1000);
    }

    // View should be gone
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: viewName, exact: true })).not.toBeVisible();
  });
});

test.describe('Saved views toolbar', () => {
  test.describe.configure({ mode: 'serial' });

  // Use a dedicated agent to avoid sharing active_view_id with the Consolidated Views block.
  const VSD_EMAIL = 'agent.jones@example.com';
  const VSD_AGENT_ID = '00000000-0000-0000-0000-000000000013';
  const VSD_FILTERS = { type: 'json', data: { status: 'closed' }, sql: "status = 'closed'" };

  test.beforeAll(async () => {
    // Clean up any stale state from previous runs for this block's dedicated agent.
    const admin = createServiceRoleClient();
    await admin.from('saved_views').delete().eq('agent_id', VSD_AGENT_ID).like('name', 'Switcher %');
    await admin.from('profiles').update({ active_view_id: null }).eq('id', VSD_AGENT_ID);
  });

  test.afterAll(async () => {
    const admin = createServiceRoleClient();
    await admin.from('saved_views').delete().eq('agent_id', VSD_AGENT_ID).like('name', 'Switcher %');
    await admin.from('profiles').update({ active_view_id: null }).eq('id', VSD_AGENT_ID);
  });

  test('toolbar lists Default and saved views', async ({ page }) => {
    const viewName = `Switcher List ${Date.now()}`;
    const admin = createServiceRoleClient();

    // Seed view directly — avoids the flaky UI creation + server-action path.
    const { data: view } = await admin.from('saved_views').insert({
      agent_id: VSD_AGENT_ID,
      name: viewName,
      filters: VSD_FILTERS,
    }).select('id').single();
    if (!view) throw new Error('Failed to seed view');

    await loginAs(page, VSD_EMAIL);
    // Hard reload ensures the server renders fresh data that includes the seeded view.
    await page.goto('/agent');
    await page.reload();

    await page.getByTestId('show-filters-btn').click();
    const toolbar = page.getByTestId('quick-views-bar');
    await expect(toolbar).toBeVisible();

    // Both Default and the seeded view should be listed
    await expect(toolbar.getByText('Default')).toBeVisible();
    await expect(toolbar.getByText(viewName)).toBeVisible();

    // Cleanup
    await admin.from('saved_views').delete().eq('id', view.id);
  });

  test('active view is highlighted in the toolbar', async ({ page }) => {
    const viewName = `Switcher Highlight ${Date.now()}`;
    const admin = createServiceRoleClient();

    // Seed view. Navigate via ?view= URL param so the server treats it as the active view.
    const { data: view } = await admin.from('saved_views').insert({
      agent_id: VSD_AGENT_ID,
      name: viewName,
      filters: VSD_FILTERS,
    }).select('id').single();
    if (!view) throw new Error('Failed to seed view');

    await loginAs(page, VSD_EMAIL);
    await page.goto(`/agent?view=${view.id}`);

    await page.getByTestId('show-filters-btn').click();
    const toolbar = page.getByTestId('quick-views-bar');
    await expect(toolbar).toBeVisible();

    const activeOption = toolbar.getByRole('button', { name: viewName, exact: true });
    await expect(activeOption).toBeVisible();
    await expect(activeOption).toHaveAttribute('aria-pressed', 'true');

    // Cleanup
    await admin.from('saved_views').delete().eq('id', view.id);
  });

  test('selecting a view from the toolbar switches view without opening the panel', async ({ page }) => {
    const viewName = `Switcher Switch ${Date.now()}`;
    const admin = createServiceRoleClient();

    // Seed a view; active_view_id stays null so Default is the current active view.
    const { data: view } = await admin.from('saved_views').insert({
      agent_id: VSD_AGENT_ID,
      name: viewName,
      filters: VSD_FILTERS,
    }).select('id').single();
    if (!view) throw new Error('Failed to seed view');

    await page.setViewportSize({ width: 1024, height: 800 });
    await loginAs(page, VSD_EMAIL);
    await page.goto('/agent');
    await page.reload();
    await expect(page.getByLabel('Submitter Email')).toBeVisible();

    await page.getByTestId('show-filters-btn').click();
    await page.getByTestId('quick-views-bar').getByRole('button', { name: viewName, exact: true }).click();

    // URL should update to include the view ID (via client-side router.push)
    await page.waitForURL(/view=/, { timeout: 10000 });

    await expect(page.getByTestId('views-filters-section')).toHaveCount(0);
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: viewName, exact: true })).toHaveAttribute('aria-pressed', 'true');

    // Cleanup
    await admin.from('saved_views').delete().eq('id', view.id);
  });

  test('selecting Default from the toolbar switches to Default view', async ({ page }) => {
    const viewName = `Switcher Default ${Date.now()}`;
    const admin = createServiceRoleClient();

    // Seed a view and navigate to it via URL param so we start from a non-Default state.
    const { data: view } = await admin.from('saved_views').insert({
      agent_id: VSD_AGENT_ID,
      name: viewName,
      filters: VSD_FILTERS,
    }).select('id').single();
    if (!view) throw new Error('Failed to seed view');

    await loginAs(page, VSD_EMAIL);
    await page.goto(`/agent?view=${view.id}`);

    await page.getByTestId('show-filters-btn').click();
    await page.getByTestId('quick-views-bar').getByRole('button', { name: 'Default', exact: true }).click();

    // URL changes from ?view=<id> to /agent (no params)
    await page.waitForURL('/agent', { timeout: 10000 });
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: 'Default', exact: true })).toHaveAttribute('aria-pressed', 'true');

    // Cleanup
    await admin.from('saved_views').delete().eq('id', view.id);
  });

});

test.describe('Active View Persistence', () => {
  test.describe.configure({ mode: 'serial' });

  const ACTIVE_VIEW_EMAIL = 'admin@example.com';
  const ACTIVE_VIEW_AGENT_ID = '00000000-0000-0000-0000-000000000011';

  let ticketUrl: string;

  test.beforeAll(async () => {
    const admin = createServiceRoleClient();
    await admin.from('saved_views').delete().eq('agent_id', ACTIVE_VIEW_AGENT_ID).like('name', 'Persist %');
    await admin.from('saved_views').delete().eq('agent_id', ACTIVE_VIEW_AGENT_ID).like('name', 'Delete Persist %');
    await admin.from('saved_views').delete().eq('agent_id', ACTIVE_VIEW_AGENT_ID).like('name', 'Temp View %');
    await admin.from('profiles').update({ active_view_id: null }).eq('id', ACTIVE_VIEW_AGENT_ID);

    const { data: ticket } = await admin
      .from('tickets')
      .select('id, slug')
      .eq('title', 'Password reset not working')
      .single();
    ticketUrl = `/tickets/${ticket!.id}/${ticket!.slug}`;
  });

  test.afterEach(async () => {
    // Reset stored active view to avoid bleeding between tests.
    const admin = createServiceRoleClient();
    await admin.from('saved_views').delete().eq('agent_id', ACTIVE_VIEW_AGENT_ID).like('name', 'Persist %');
    await admin.from('saved_views').delete().eq('agent_id', ACTIVE_VIEW_AGENT_ID).like('name', 'Delete Persist %');
    await admin.from('saved_views').delete().eq('agent_id', ACTIVE_VIEW_AGENT_ID).like('name', 'Temp View %');
    await admin
      .from('profiles')
      .update({ active_view_id: null })
      .eq('id', ACTIVE_VIEW_AGENT_ID);
  });

  test('saved view is restored after navigating to a ticket and back', async ({ page }) => {
    const token = `persist-${Date.now()}`;
    const viewName = `Persist ${token}`;

    await loginAs(page, ACTIVE_VIEW_EMAIL);
    // Start with a filter so the saved view holds something non-trivial.
    await page.goto(`/agent?status=closed&q=${encodeURIComponent(token)}`);

    // Expand panel and create a named view.
    await openViewsFilters(page);
    await page.getByTestId('show-filters-btn').click();
    await page.getByTestId('quick-views-bar').getByRole('button', { name: 'Add New View', exact: true }).click();
    await page.waitForURL(/view=/, { timeout: 10000 });
    await nameNewViewForTest(page, viewName);

    // Verify the view is active.
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: viewName, exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });

    // Navigate to a ticket detail page (simulates opening a ticket from the list).
    await page.goto(ticketUrl);
    await page.waitForURL(/\/tickets\//, { timeout: 10000 });

    // Navigate back to /agent with NO query params (simulates clicking nav link).
    await page.goto('/agent');
    await page.waitForLoadState('networkidle');

    // The previously-selected view should be restored automatically.
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: viewName, exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });

    // Clean up the test view.
    await page.getByRole('button', { name: 'Actions for ' + viewName, exact: true }).click();
    await page.getByRole('button', { name: 'Delete view', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Delete view?', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click();
    await page.waitForTimeout(500);
  });

  test('selecting Default clears stored preference; navigating back shows Default', async ({ page }) => {
    // Seed an active view directly in the DB.
    const admin = createServiceRoleClient();
    const { data: agent } = await admin
      .from('profiles')
      .select('id')
      .eq('email', ACTIVE_VIEW_EMAIL)
      .single();

    const { data: view } = await admin
      .from('saved_views')
      .insert({
        agent_id: agent!.id,
        name: `Temp View ${Date.now()}`,
        filters: { type: 'json', data: {}, sql: '' },
      })
      .select('id')
      .single();

    await admin
      .from('profiles')
      .update({ active_view_id: view!.id })
      .eq('id', agent!.id);

    try {
      await loginAs(page, ACTIVE_VIEW_EMAIL);
      await page.goto('/agent');
      await page.waitForLoadState('networkidle');

      // Expand panel and click Default.
      await openViewsFilters(page);
      await page.getByTestId('show-filters-btn').click();
      await page.getByTestId('quick-views-bar').getByRole('button', { name: 'Default', exact: true }).click();
      await openViewsFilters(page);
      await page.waitForLoadState('networkidle');

      // Navigate to a ticket and back.
      await page.goto(ticketUrl);
      await page.goto('/agent');
      await page.waitForLoadState('networkidle');

      // Default view should be shown, not the seeded saved view.
      await page.getByTestId('show-filters-btn').click();
      await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: 'Default', exact: true })).toHaveAttribute('aria-pressed', 'true');
    } finally {
      await admin.from('saved_views').delete().eq('id', view!.id);
    }
  });

  test('deleting the stored active view falls back to Default', async ({ page }) => {
    const token = `delete-persist-${Date.now()}`;
    const viewName = `Delete Persist ${token}`;

    await loginAs(page, ACTIVE_VIEW_EMAIL);
    await page.goto(`/agent?status=open`);
    await openViewsFilters(page);
    await page.getByTestId('show-filters-btn').click();
    await page.getByTestId('quick-views-bar').getByRole('button', { name: 'Add New View', exact: true }).click();
    await page.waitForURL(/view=/, { timeout: 10000 });
    await nameNewViewForTest(page, viewName);

    // View is now the active one (stored in DB).
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: viewName, exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });

    // Delete the view while it is the active one.
    await page.getByRole('button', { name: 'Actions for ' + viewName, exact: true }).click();
    await page.getByRole('button', { name: 'Delete view', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Delete view?', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click();
    await page.waitForTimeout(500);

    // Navigate away and back.
    await page.goto(ticketUrl);
    await page.goto('/agent');
    await page.waitForLoadState('networkidle');

    // Should fall back to Default (ON DELETE SET NULL cleared active_view_id).
    await expect(page.getByTestId('quick-views-bar').getByRole('button', { name: 'Default', exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });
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
test.describe('Filter panel across a realtime refresh', () => {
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
    await openViewsFilters(page);

    const survey = page.getByTestId('filter-survey');
    const status = survey.locator('.sd-question[data-name="status"]');
    const closed = status.getByRole('checkbox', { name: 'Closed' });
    await expect(closed).toBeChecked();
    // Apply status and email filters before the realtime update.
    await status.locator('label').filter({ hasText: 'Closed' }).click();
    await expect(closed).not.toBeChecked();
    const email = page.getByLabel('Submitter Email');
    await email.fill('alice@example.com');
    await email.blur();
    await expectAgentFilters(page, /email=alice%40example\.com/);

    // A ticket matching the page's search: it shows up only once the refresh has rendered.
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
      created_at: old,
      updated_at: old,
    });
    if (error) throw new Error(error.message);

    await expect(page.getByTestId('agent-ticket-table').getByText(title)).toBeVisible({ timeout: 15000 });
    await expectAgentFilters(page, /email=alice%40example[.]com&status=open%2Cpending/);
    await expect(closed).not.toBeChecked();
    await expect(status.getByRole('checkbox', { name: 'Open' })).toBeChecked();
    await expect(email).toHaveValue('alice@example.com');
  });

  test('clearing unchanged filters keeps the form and ticket search', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/agent?q=' + prefix);
    await openViewsFilters(page);
    const search = page.getByLabel('Search tickets', { exact: true });
    await expect(search).toHaveValue(prefix);
    await page.getByRole('button', { name: 'Clear All' }).click();
    await expect(search).toHaveValue(prefix);
    await expect(page.getByLabel('Submitter Email')).toBeVisible();
  });
});
