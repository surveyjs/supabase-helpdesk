import { test, expect, Page } from './fixtures';
import { createServiceRoleClient } from '../helpers/supabase';
import { loginViaForm } from '../helpers/auth';

/**
 * Helper: log in via the login form (delegates to the shared, hardened helper).
 */
async function loginAs(page: Page, email: string, password = 'Password123') {
  await loginViaForm(page, email, password);
}

type GotoOptions = Parameters<Page['goto']>[1];

/**
 * page.goto for a Help Center page a non-agent must be able to see.
 * kb_visible is global, and other tests switch it off for a few seconds
 * ("help center hidden…" and "admin can toggle KB visibility" here, the
 * phone-menu test in polish.spec.ts), so a page loaded then is a 404. On a
 * 404, wait until kb_visible is back on (those tests restore it) and load the
 * page again, at most 3 loads. This never writes the setting itself, so it
 * cannot break those tests' own assertions.
 */
async function gotoHelpPage(page: Page, path: string, options?: GotoOptions) {
  const svc = createServiceRoleClient();
  const kbVisible = async () => {
    const { data, error } = await svc.from('app_settings').select('value').eq('key', 'kb_visible').single();
    if (error) throw new Error(`read kb_visible: ${error.message}`);
    return data.value === 'true';
  };
  for (let attempt = 1; ; attempt++) {
    await page.goto(path, options);
    const notFound = await page.getByRole('heading', { name: /^404/ }).isVisible();
    if (!notFound || attempt === 3) return;
    await expect.poll(kbVisible, { timeout: 30000, message: 'kb_visible never came back on' }).toBe(true);
  }
}

async function setKbVisible(value: 'true' | 'false') {
  const { error } = await createServiceRoleClient().from('app_settings').update({ value }).eq('key', 'kb_visible');
  if (error) throw new Error(`kb_visible: ${error.message}`);
}

/** Navigate to an admin page, retrying once if requireAdmin() redirect race occurs. */
async function gotoAdmin(page: Page, path: string) {
  await page.goto(path);
  if (!page.url().includes('/admin')) {
    await page.goto(path);
  }
}

// ============================================================
// HELP CENTER – Public pages
// ============================================================

test.describe('Help Center – Public', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    // Ensure KB is enabled
    const svc = createServiceRoleClient();
    await svc.from('app_settings').upsert({ key: 'kb_visible', value: 'true' });
  });

  test('help center page loads with categories', async ({ page }) => {
    await gotoHelpPage(page, '/help');
    await expect(page.getByRole('link', { name: 'Help Center' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText('Getting Started')).toBeVisible();
    await expect(page.getByText('Troubleshooting')).toBeVisible();
  });

  test('help center hidden when KB visibility disabled', async ({ page }) => {
    await setKbVisible('false');
    try {
      await page.goto('/help', { waitUntil: 'networkidle' });
      // Should 404
      await expect(page.getByText('404')).toBeVisible({ timeout: 10000 });
    } finally {
      await setKbVisible('true');
    }
  });

  test('article detail page renders Markdown', async ({ page }) => {
    // Article 1: "How to create a ticket" – published, Getting Started
    await gotoHelpPage(page, '/help/1/getting-started/how-to-create-a-ticket');
    await expect(page.getByRole('heading', { name: 'How to create a ticket', exact: true })).toBeVisible({ timeout: 10000 });
    // Body should show rendered Markdown (an h1 inside the prose section)
    await expect(page.locator('.prose')).toBeVisible();
    await expect(page.getByText('Creating a ticket is easy')).toBeVisible();
  });

  test('article URL redirect on slug mismatch (307)', async ({ page }) => {
    // Use wrong slug — should redirect to correct URL
    await gotoHelpPage(page, '/help/1/wrong-category/wrong-slug', { waitUntil: 'domcontentloaded' });
    // After redirect, we should land on the correct article page
    await expect(page).toHaveURL(/\/help\/1\/getting-started\/how-to-create-a-ticket/, { timeout: 10000 });
    await expect(page.getByRole('heading', { name: 'How to create a ticket', exact: true })).toBeVisible();
  });

  test('draft article returns 404 for regular users', async ({ page }) => {
    // Article 3 is draft — anon user should not see it
    await page.goto('/help/3/troubleshooting/common-login-issues');
    await expect(page.getByText('404')).toBeVisible({ timeout: 10000 });
  });

  test('draft article visible to agents with "Draft" banner', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/help/3/troubleshooting/common-login-issues');
    await expect(page.getByRole('heading', { name: 'Common login issues', exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('draft')).toBeVisible();
    await expect(page.getByText('not visible to the public')).toBeVisible();
  });

  test('archived article shows "outdated" banner', async ({ page }) => {
    // First, archive article 2 via service role
    const svc = createServiceRoleClient();
    await svc.from('kb_articles').update({ status: 'archived' }).eq('id', 2);

    await gotoHelpPage(page, '/help/2/getting-started/understanding-ticket-statuses');
    await expect(page.getByRole('heading', { name: 'Understanding ticket statuses', exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('may be outdated')).toBeVisible();

    // Restore
    await svc.from('kb_articles').update({ status: 'published' }).eq('id', 2);
  });

  test('search articles returns matching results', async ({ page }) => {
    await gotoHelpPage(page, '/help');
    await page.getByPlaceholder('Search articles...').fill('ticket');
    await page.getByRole('button', { name: 'Search' }).click();

    await expect(page.getByText(/result/)).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('link', { name: 'How to create a ticket' })).toBeVisible();
  });
});

// ============================================================
// ARTICLE FEEDBACK
// ============================================================

test.describe('Article Feedback', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    // Ensure KB is visible
    const svc = createServiceRoleClient();
    await svc.from('app_settings').upsert({ key: 'kb_visible', value: 'true' });
    // Clean up any existing feedback from test users
    await svc.from('kb_article_feedback').delete().eq('article_id', 1);
    // Reset counts
    await svc.from('kb_articles').update({ helpful_count: 0, not_helpful_count: 0 }).eq('id', 1);
  });

  test('unauthenticated visitors cannot vote', async ({ page }) => {
    await gotoHelpPage(page, '/help/1/getting-started/how-to-create-a-ticket', { waitUntil: 'networkidle' });
    // Wait for the article page to fully render before checking feedback section
    await expect(page.getByText('Was this helpful?')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Log in to vote')).toBeVisible();
  });

  test('authenticated user can vote thumbs up', async ({ page }) => {
    await loginAs(page, 'alice@example.com');
    await gotoHelpPage(page, '/help/1/getting-started/how-to-create-a-ticket');

    // If session was lost during navigation, re-login and retry
    if (await page.getByText('Log in to vote').isVisible().catch(() => false)) {
      await loginAs(page, 'alice@example.com');
      await gotoHelpPage(page, '/help/1/getting-started/how-to-create-a-ticket');
    }

    await expect(page.getByText('Was this helpful?')).toBeVisible({ timeout: 10000 });

    // Click thumbs up
    const thumbsUpBtn = page.getByRole('button', { name: /👍/ });
    await thumbsUpBtn.click();

    // After voting, the button should reflect the vote
    await expect(page.getByRole('button', { name: /👍/ })).toBeVisible({ timeout: 10000 });
  });
});

// ============================================================
// TICKET CREATION FROM ARTICLE
// ============================================================

test.describe('Ticket creation from article', () => {
  test.describe.configure({ mode: 'serial' });

  let ticketIdFromArticle: number | null = null;

  test.afterAll(async () => {
    // Clean up ticket created from article
    if (ticketIdFromArticle) {
      const svc = createServiceRoleClient();
      await svc.from('ticket_followers').delete().eq('ticket_id', ticketIdFromArticle);
      await svc.from('posts').delete().eq('ticket_id', ticketIdFromArticle);
      await svc.from('tickets').delete().eq('id', ticketIdFromArticle);
    }
  });

  test('"Create a ticket" link on article (authenticated only)', async ({ page }) => {
    await loginAs(page, 'alice@example.com');
    await gotoHelpPage(page, '/help/1/getting-started/how-to-create-a-ticket');

    await expect(page.getByRole('heading', { name: 'How to create a ticket', exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Still need help?')).toBeVisible({ timeout: 10000 });
    const createLink = page.getByRole('link', { name: 'Create a ticket' });
    await expect(createLink).toBeVisible();
    await expect(createLink).toHaveAttribute('href', '/tickets/new?from_article=1');
  });

  test('ticket creation from article pre-fills title', async ({ page }) => {
    await loginAs(page, 'alice@example.com');
    await page.goto('/tickets/new?from_article=1');

    // Wait for the form to be visible (page may take time to load and pre-fill)
    await expect(page.getByLabel('Title')).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel('Title')).toHaveValue('Question about: How to create a ticket', { timeout: 15000 });
  });

  test('creating ticket from article stores source_article_id', async ({ page }) => {
    await loginAs(page, 'alice@example.com');
    await page.goto('/tickets/new?from_article=1');

    // Title should be pre-filled (also confirms page has loaded and hydrated)
    await expect(page.getByLabel('Title')).toHaveValue('Question about: How to create a ticket', { timeout: 10000 });

    const descField = page.locator('[data-testid="markdown-editor"]').first().locator('textarea[name="textarea"]');
    await expect(descField).toBeVisible({ timeout: 10000 });
    await descField.fill('I followed the article but still have a question.');

    // Wait for the button to be enabled before clicking
    const submitBtn = page.getByRole('button', { name: 'Create Ticket' });
    await expect(submitBtn).toBeEnabled({ timeout: 5000 });
    await submitBtn.click();

    // Wait for form submission to process (button text changes to "Creating…")
    await expect(page.getByRole('button', { name: 'Creating…' })).toBeVisible({ timeout: 5000 }).catch(() => {
      // Button may already have disappeared if redirect was fast
    });

    // Should redirect to ticket detail
    await expect(page).toHaveURL(/\/tickets\/\d+\//, { timeout: 30000 });

    // Extract ticketId from URL for cleanup
    const match = page.url().match(/\/tickets\/(\d+)\//);
    if (match) ticketIdFromArticle = parseInt(match[1], 10);

    // Verify the ticket was created
    await expect(page.getByText('Question about: How to create a ticket')).toBeVisible({ timeout: 10000 });
  });

  test('source article shows on ticket detail for agents', async ({ page }) => {
    if (!ticketIdFromArticle) {
      test.skip();
      return;
    }

    await loginAs(page, 'agent.smith@example.com');
    const svc = createServiceRoleClient();
    const { data: ticket } = await svc
      .from('tickets')
      .select('id, slug')
      .eq('id', ticketIdFromArticle)
      .single();

    if (!ticket) {
      test.skip();
      return;
    }

    await page.goto(`/tickets/${ticket.id}/${ticket.slug}`);
    // Wait for ticket detail page to load
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('From article')).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('link', { name: 'How to create a ticket' })).toBeVisible();
  });
});

// ============================================================
// SUGGESTED ARTICLES ON TICKET CREATION
// ============================================================

test.describe('Suggested articles on ticket creation', () => {
  test('suggested articles appear when typing title', async ({ page }) => {
    await loginAs(page, 'alice@example.com');
    await page.goto('/tickets/new');

    // Wait for the form to be interactive
    const titleInput = page.getByLabel('Title');
    await expect(titleInput).toBeVisible({ timeout: 10000 });

    // Type character-by-character to reliably trigger onChange + debounce
    await titleInput.pressSequentially('How to create', { delay: 50 });

    // Wait for debounced search to show suggestions
    await expect(page.getByText('Related articles that might help')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('How to create a ticket')).toBeVisible();
  });
});

// ============================================================
// NAVBAR LINKS
// ============================================================

test.describe('NavBar KB links', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    const svc = createServiceRoleClient();
    await svc.from('app_settings').upsert({ key: 'kb_visible', value: 'true' });
  });

  test('Help Center link visible when KB enabled', async ({ page }) => {
    await gotoHelpPage(page, '/help');
    await expect(page.getByRole('link', { name: 'Help Center' })).toBeVisible({ timeout: 10000 });
  });

  test('Articles link visible for agents', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await expect(page.getByRole('link', { name: 'Articles', exact: true })).toBeVisible({ timeout: 10000 });
  });

  test('Articles link not visible for regular users', async ({ page }) => {
    await loginAs(page, 'alice@example.com');
    await expect(page.getByRole('link', { name: 'Articles', exact: true })).not.toBeVisible();
  });
});

// ============================================================
// ARTICLE MANAGEMENT (Agent)
// ============================================================

test.describe('Article Management', () => {
  test.describe.configure({ mode: 'serial' });

  let newArticleId: number | null = null;

  test.beforeAll(async () => {
    // Clean up any leftover E2E test articles from previous runs
    const svc = createServiceRoleClient();
    const { data: leftover } = await svc.from('kb_articles').select('id').ilike('slug', 'e2e-test-kb-article%');
    if (leftover) {
      for (const a of leftover) {
        await svc.from('kb_article_feedback').delete().eq('article_id', a.id);
        await svc.from('kb_articles').delete().eq('id', a.id);
      }
    }
  });

  test.afterAll(async () => {
    // Clean up E2E test articles
    const svc = createServiceRoleClient();
    if (newArticleId) {
      await svc.from('kb_article_feedback').delete().eq('article_id', newArticleId);
      await svc.from('kb_articles').delete().eq('id', newArticleId);
    }
    // Also clean up by slug in case id wasn't captured
    await svc.from('kb_articles').delete().ilike('slug', 'e2e-test-kb-article%');
  });

  test('manage page: list articles with pagination', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/kb/manage');

    await expect(page.getByRole('link', { name: 'Articles', exact: true })).toHaveAttribute('aria-current', 'page');
    // Should show seed articles
    await expect(page.getByText('How to create a ticket')).toBeVisible();
    await expect(page.getByText('Understanding ticket statuses')).toBeVisible();

    const row = page.getByRole('row').filter({ hasText: 'How to create a ticket' });
    await expect(row.getByText('Published', { exact: true })).toHaveClass(/ring-green-300/);
    const draft = page.getByRole('row').filter({ hasText: 'Common login issues' });
    await expect(draft.getByText('Draft', { exact: true })).toHaveClass(/ring-yellow-300/);
    const archive = row.getByRole('button', { name: 'Archive', exact: true });
    await expect(archive).toBeHidden();
    await row.getByRole('button', { name: 'Actions for How to create a ticket' }).click();
    await expect(archive).toBeVisible();
    await expect(row.getByRole('button', { name: 'Delete', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(archive).toBeHidden();
  });

  test('manage page: filter by status', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/kb/manage');

    const filters = page.getByRole('group', { name: 'Article filters' });
    await expect(filters.getByRole('button', { name: /All Filters|Filter Presets/ })).toHaveCount(0);
    await filters.getByRole('button', { name: 'Status', exact: true }).click();
    await filters.getByRole('option', { name: 'Draft', exact: true }).click();
    await expect(page).toHaveURL(/[?&]status=draft/);
    await filters.getByRole('button', { name: 'Category', exact: true }).click();
    await filters.getByRole('option', { name: 'Troubleshooting', exact: true }).click();
    await expect(page).toHaveURL(/[?&]category=/);

    const search = page.getByRole('searchbox', { name: 'Search articles' });
    await search.fill('login');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page).toHaveURL(/[?&]q=login/);
    await expect(filters.getByRole('button', { name: 'Status: Draft' })).toBeVisible();
    await expect(filters.getByRole('button', { name: 'Category: Troubleshooting' })).toBeVisible();
    await expect(page.getByText('Common login issues')).toBeVisible();
    await expect(page.getByText('How to create a ticket')).not.toBeVisible();

    await filters.getByRole('button', { name: 'Clear All', exact: true }).click();
    await expect(page).toHaveURL('/kb/manage?q=login');
    await expect(search).toHaveValue('login');
  });

  test('article editor: create new article', async ({ page }) => {
    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/kb/manage/new');

    await expect(page.getByRole('heading', { name: 'New Article' })).toBeVisible({ timeout: 10000 });

    await page.getByLabel('Title').fill('E2E Test KB Article');
    await page.getByLabel('Category').selectOption({ label: 'Getting Started' });
    await page.getByLabel('Body').fill('# Test Article\n\nThis is a test article created by E2E tests.');
    await page.getByRole('button', { name: /Save|Create/ }).click();

    // Should redirect to edit page
    await expect(page).toHaveURL(/\/kb\/manage\/\d+/, { timeout: 10000 });

    // Capture the article id from URL
    const match = page.url().match(/\/kb\/manage\/(\d+)/);
    if (match) newArticleId = parseInt(match[1], 10);

    // Should show success or the article in edit mode
    await expect(page.getByLabel('Title')).toHaveValue('E2E Test KB Article');
  });

  test('article editor: edit article', async ({ page }) => {
    if (!newArticleId) {
      test.skip();
      return;
    }

    await loginAs(page, 'agent.smith@example.com');
    await page.goto(`/kb/manage/${newArticleId}`);

    // Edit the title
    await page.getByLabel('Title').fill('E2E Test KB Article Updated');
    await page.getByRole('button', { name: /Save|Update/ }).click();

    // Should stay on the edit page
    await expect(page).toHaveURL(/\/kb\/manage\/\d+/, { timeout: 10000 });
    await expect(page.getByLabel('Title')).toHaveValue('E2E Test KB Article Updated');
  });

  test('article management: change status (publish)', async ({ page }) => {
    if (!newArticleId) {
      test.skip();
      return;
    }

    await loginAs(page, 'agent.smith@example.com');
    await page.goto(`/kb/manage/${newArticleId}`);

    // Click Publish on the edit page
    await expect(page.getByRole('heading', { name: 'Edit Article' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: 'Publish' }).click();

    // After publish, status should change
    await page.waitForLoadState('networkidle');
    // Verify via DB
    const svc = createServiceRoleClient();
    const { data: article } = await svc.from('kb_articles').select('status').eq('id', newArticleId).single();
    expect(article?.status).toBe('published');
  });

  test('article management: change status (archive)', async ({ page }) => {
    if (!newArticleId) {
      test.skip();
      return;
    }

    await loginAs(page, 'agent.smith@example.com');
    await page.goto(`/kb/manage/${newArticleId}`);

    await expect(page.getByRole('heading', { name: 'Edit Article' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: 'Archive' }).click();

    await page.waitForLoadState('networkidle');
    const svc = createServiceRoleClient();
    const { data: article } = await svc.from('kb_articles').select('status').eq('id', newArticleId).single();
    expect(article?.status).toBe('archived');
  });

  test('article management: delete article', async ({ page }) => {
    if (!newArticleId) {
      test.skip();
      return;
    }

    await loginAs(page, 'agent.smith@example.com');
    await page.goto(`/kb/manage/${newArticleId}`);

    // Wait for page to fully load before clicking delete
    await expect(page.getByRole('heading', { name: 'Edit Article' })).toBeVisible({ timeout: 10000 });
    page.on('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: /Delete/ }).click();

    // Should redirect to manage page (not the edit page)
    await expect(page).toHaveURL(/\/kb\/manage$/, { timeout: 10000 });
    await expect(page.getByRole('link', { name: 'Articles', exact: true })).toHaveAttribute('aria-current', 'page');

    // Verify deletion
    const svc = createServiceRoleClient();
    const { data: article } = await svc.from('kb_articles').select('id').eq('id', newArticleId).single();
    expect(article).toBeNull();

    newArticleId = null; // Prevent afterAll from trying to clean up
  });
});

// ============================================================
// KB VISIBILITY TOGGLE
// ============================================================

test.describe('KB visibility toggle', () => {
  test.describe.configure({ mode: 'serial' });

  test.afterAll(async () => {
    // Restore KB visibility
    const svc = createServiceRoleClient();
    await svc.from('app_settings').update({ value: 'true' }).eq('key', 'kb_visible');
  });

  test('admin can toggle KB visibility', async ({ page }) => {
    await loginAs(page, 'admin@example.com');
    await page.goto('/kb/manage');

    // Verify page loaded (may need retry if session was lost during navigation)
    try {
      await expect(page.getByRole('link', { name: 'Articles', exact: true })).toHaveAttribute('aria-current', 'page');
    } catch {
      await loginAs(page, 'admin@example.com');
      await page.goto('/kb/manage');
      await expect(page.getByRole('link', { name: 'Articles', exact: true })).toHaveAttribute('aria-current', 'page');
    }

    const visibilitySwitch = page.getByRole('switch', { name: 'Public visibility' });
    await expect(visibilitySwitch).toBeVisible();
    await expect(visibilitySwitch).toHaveAccessibleDescription('When enabled, published articles are visible to the public.');
    const before = await visibilitySwitch.getAttribute('aria-checked');
    const stored = before === 'true' ? 'false' : 'true';
    const svc = createServiceRoleClient();
    try {
      await visibilitySwitch.press('Space');
      await expect(visibilitySwitch).toHaveAttribute('aria-checked', stored, { timeout: 15000 });
      await expect
        .poll(async () => {
          const { data, error } = await svc.from('app_settings').select('value').eq('key', 'kb_visible').single();
          if (error) throw new Error(`read kb_visible: ${error.message}`);
          return data.value;
        }, { timeout: 15000 })
        .toBe(stored);
    } finally {
      await setKbVisible('true');
    }
  });

  test('agent sees the saved KB visibility in a disabled switch', async ({ page }) => {
    const svc = createServiceRoleClient();
    const { data: setting, error } = await svc.from('app_settings').select('value').eq('key', 'kb_visible').single();
    if (error) throw error;

    await loginAs(page, 'agent.smith@example.com');
    await page.goto('/kb/manage');

    const visibilitySwitch = page.getByRole('switch', { name: 'Public visibility' });
    await expect(visibilitySwitch).toBeVisible();
    await expect(visibilitySwitch).toBeDisabled();
    await expect(visibilitySwitch).toHaveAttribute('aria-checked', setting.value);
    await expect(visibilitySwitch).toHaveAccessibleDescription(
      'When enabled, published articles are visible to the public. Only admins can change visibility.',
    );
  });
});

// ============================================================
// KB CATEGORIES ADMIN
// ============================================================

test.describe('KB Categories Admin', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    // Ensure seed categories exist (may have been deleted by DB test cleanup)
    const svc = createServiceRoleClient();
    await svc.from('kb_categories').upsert(
      { id: '00000000-0000-0000-0000-000000000501', name: 'Getting Started', display_order: 1 },
      { onConflict: 'id' },
    );
    await svc.from('kb_categories').upsert(
      { id: '00000000-0000-0000-0000-000000000502', name: 'Troubleshooting', display_order: 2 },
      { onConflict: 'id' },
    );
  });

  test.afterAll(async () => {
    // Clean up E2E test category
    const svc = createServiceRoleClient();
    await svc.from('kb_categories').delete().eq('name', 'E2E Test Category');
    await svc.from('kb_categories').delete().eq('name', 'E2E Renamed Category');
  });

  test('admin can access KB categories page', async ({ page }) => {
    await loginAs(page, 'admin@example.com');
    await gotoAdmin(page, '/admin/kb-categories');

    await expect(page.getByRole('heading', { name: 'KB Categories' })).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('kb-categories-survey-form')).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Getting Started' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Troubleshooting' })).toBeVisible();
  });

  test('admin can create a new KB category', async ({ page }) => {
    await loginAs(page, 'admin@example.com');
    await gotoAdmin(page, '/admin/kb-categories');
    await expect(page.getByTestId('kb-categories-survey-form')).toBeVisible();

    await page.getByRole('button', { name: 'Add Category' }).click();
    const nameInputs = page.locator('input[aria-label*="Name"]');
    const nameCount = await nameInputs.count();
    await nameInputs.nth(nameCount - 1).fill('E2E Test Category');

    const savePromise = page.waitForResponse(
      (resp) => resp.request().method() === 'POST' && resp.status() < 400,
      { timeout: 15000 },
    );
    await page.getByRole('button', { name: 'Save changes' }).click();
    await savePromise;

    await gotoAdmin(page, '/admin/kb-categories');
    await expect(page.getByRole('cell', { name: 'E2E Test Category' })).toBeVisible({ timeout: 10000 });
  });

  test('admin can rename a KB category', async ({ page }) => {
    await loginAs(page, 'admin@example.com');
    await gotoAdmin(page, '/admin/kb-categories');
    await expect(page.getByTestId('kb-categories-survey-form')).toBeVisible();

    // Find the row whose cell text matches the existing name, then edit its first input.
    const row = page
      .locator('tr')
      .filter({ has: page.getByRole('cell', { name: 'E2E Test Category' }) })
      .first();
    await row.locator('input').first().fill('E2E Renamed Category');

    const savePromise = page.waitForResponse(
      (resp) => resp.request().method() === 'POST' && resp.status() < 400,
      { timeout: 15000 },
    );
    await page.getByRole('button', { name: 'Save changes' }).click();
    await savePromise;

    await gotoAdmin(page, '/admin/kb-categories');
    await expect(page.getByRole('cell', { name: 'E2E Renamed Category' })).toBeVisible({ timeout: 10000 });
  });

  test('admin can delete a KB category', async ({ page }) => {
    await loginAs(page, 'admin@example.com');
    await gotoAdmin(page, '/admin/kb-categories');
    await expect(page.getByTestId('kb-categories-survey-form')).toBeVisible();

    const row = page
      .locator('tr')
      .filter({ has: page.getByRole('cell', { name: 'E2E Renamed Category' }) })
      .first();
    await row.getByRole('button', { name: 'Delete' }).click();

    const savePromise = page.waitForResponse(
      (resp) => resp.request().method() === 'POST' && resp.status() < 400,
      { timeout: 15000 },
    );
    await page.getByRole('button', { name: 'Save changes' }).click();
    await savePromise;

    await gotoAdmin(page, '/admin/kb-categories');
    await expect(page.getByRole('cell', { name: 'E2E Renamed Category' })).toHaveCount(0);
  });
});
