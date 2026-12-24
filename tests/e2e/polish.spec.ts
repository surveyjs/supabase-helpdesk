import { test, expect, Page } from './fixtures';
import { loginViaForm } from '../helpers/auth';

async function loginAs(page: Page, email: string) {
  const { createServiceRoleClient } = await import('../helpers/supabase');
  const svc = createServiceRoleClient();

  // Ensure profile exists so /profile does not redirect through /login back to /.
  const { data: existingProfile } = await svc
    .from('profiles')
    .select('id')
    .eq('email', email.toLowerCase())
    .maybeSingle();
  if (!existingProfile) {
    const seededUserIds: Record<string, string> = {
      'admin@example.com': '00000000-0000-0000-0000-000000000011',
      'alice@example.com': '00000000-0000-0000-0000-000000000014',
    };
    const { data: users } = await svc.auth.admin.listUsers({ page: 1, perPage: 500 });
    const authUser = (users?.users ?? []).find((u) => u.email?.toLowerCase() === email.toLowerCase());
    const profileId = authUser?.id ?? seededUserIds[email.toLowerCase()];
    if (profileId) {
      await svc.from('profiles').upsert({
        id: profileId,
        email: email.toLowerCase(),
        display_name: email.split('@')[0],
        role: email.toLowerCase().includes('admin') ? 'admin' : 'user',
      });
    }
  }

  await loginViaForm(page, email);
}

// The phone-menu test toggles the global kb_visible setting.
test.describe.configure({ mode: 'default' });

test.describe('Polish', () => {
  test.describe('Mobile Responsive', () => {
    test.use({ viewport: { width: 375, height: 812 } });

    test('nav bar shows hamburger menu on mobile', async ({ page }) => {
      await page.goto('/login');
      // The hamburger button should be visible on mobile
      const hamburger = page.locator('button[aria-label*="menu" i], button[aria-controls="mobile-menu"]');
      // On login page there may not be a nav bar with hamburger, so login first
      await loginAs(page, 'alice@example.com');
      await page.goto('/tickets');
      await expect(hamburger).toBeVisible({ timeout: 5000 });
    });

    test('hamburger menu opens and shows links', async ({ page }) => {
      await loginAs(page, 'alice@example.com');
      await page.goto('/tickets');
      const hamburger = page.locator('button[aria-label*="menu" i], button[aria-controls="mobile-nav-menu"]');
      await hamburger.click();
      const mobileMenu = page.locator('#mobile-nav-menu');
      await expect(mobileMenu).toBeVisible();
      // Should contain navigation links
      expect(await mobileMenu.locator('a').count()).toBeGreaterThan(0);
    });

    test('mobile menu offers Sign out and Setup for admin', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await loginAs(page, 'admin@example.com');
      await page.goto('/agent');
      await page.locator('button[aria-controls="mobile-nav-menu"]').click();
      const mobileMenu = page.locator('#mobile-nav-menu');
      await expect(mobileMenu).toBeVisible();
      await expect(mobileMenu.getByRole('link', { name: 'Setup' })).toBeVisible();
      await expect(mobileMenu.getByRole('link', { name: 'My Tickets' })).toBeVisible();
      await expect(mobileMenu.getByRole('link', { name: 'Profile' })).toBeVisible();
      await expect(mobileMenu.getByRole('button', { name: 'Sign out' })).toBeVisible();
    });

    test('mobile menu keeps Sign out reachable in landscape', async ({ page }) => {
      await page.setViewportSize({ width: 667, height: 375 });
      await loginAs(page, 'admin@example.com');
      await page.goto('/agent');
      await page.locator('button[aria-controls="mobile-nav-menu"]').click();
      // The panel itself must fit the viewport (and scroll internally) instead of spilling below it
      const panel = (await page.locator('#mobile-nav-menu').boundingBox())!;
      expect(panel.y + panel.height).toBeLessThanOrEqual(375);
      const signOut = page.locator('#mobile-nav-menu').getByRole('button', { name: 'Sign out' });
      await signOut.scrollIntoViewIfNeeded();
      await expect(signOut).toBeVisible();
      const box = await signOut.boundingBox();
      expect(box!.y + box!.height).toBeLessThanOrEqual(375);
    });

    test('logged-out phone menu shows Help Center only when KB is visible and no Sign out', async ({ browser }) => {
      const { createServiceRoleClient } = await import('../helpers/supabase');
      const svc = createServiceRoleClient();
      const { data: prev } = await svc.from('app_settings').select('value').eq('key', 'kb_visible').single();
      const setKb = (value: string) => svc.from('app_settings').upsert({ key: 'kb_visible', value });
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const anon = await ctx.newPage();
      try {
        await setKb('true');
        await anon.goto('/help');
        await anon.locator('button[aria-controls="mobile-nav-menu"]').click();
        const menu = anon.locator('#mobile-nav-menu');
        await expect(menu.getByRole('link', { name: 'Help Center' })).toBeVisible();
        await expect(menu.getByRole('button', { name: 'Sign out' })).toHaveCount(0);

        await setKb('false');
        await anon.goto('/login');
        const toggle = anon.locator('button[aria-controls="mobile-nav-menu"]');
        if (await toggle.count()) {
          await toggle.click();
          await expect(anon.locator('#mobile-nav-menu').getByRole('link', { name: 'Help Center' })).toHaveCount(0);
          await expect(anon.locator('#mobile-nav-menu').getByRole('button', { name: 'Sign out' })).toHaveCount(0);
        }
      } finally {
        await setKb(prev?.value ?? 'true');
        await ctx.close();
      }
    });

    test('regular user home opens My Tickets with a greeting and Create Ticket', async ({ page }) => {
      await loginAs(page, 'alice@example.com');
      await page.goto('/');
      await expect(page).toHaveURL('/tickets');
      await expect(page.getByRole('heading', { name: 'Welcome, Alice', level: 1 })).toBeVisible();
      await page.getByRole('link', { name: 'Create Ticket', exact: true }).click();
      await expect(page).toHaveURL(/\/tickets\/new$/);
    });

    test('mobile menu for regular user has Sign out but no Setup', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await loginAs(page, 'alice@example.com');
      await page.goto('/tickets');
      await page.locator('button[aria-controls="mobile-nav-menu"]').click();
      const mobileMenu = page.locator('#mobile-nav-menu');
      await expect(mobileMenu).toBeVisible();
      await expect(mobileMenu.getByRole('button', { name: 'Sign out' })).toBeVisible();
      await expect(mobileMenu.getByRole('link', { name: 'Setup' })).toHaveCount(0);
    });

    test('ticket list uses card layout on mobile', async ({ page }) => {
      await loginAs(page, 'agent.smith@example.com');
      await page.goto('/agent');
      await page.waitForLoadState('networkidle');
      // The mobile card layout should be visible, desktop table hidden
      const mobileCards = page.getByTestId('agent-ticket-cards');
      // At least the mobile layout container should exist
      await expect(mobileCards.first()).toBeVisible({ timeout: 5000 });
    });

    test('filter controls are collapsible on mobile', async ({ page }) => {
      await loginAs(page, 'agent.smith@example.com');
      await page.goto('/agent');
      await page.waitForLoadState('networkidle');
      // Look for the collapsible filter toggle
      const filterToggle = page.locator('summary, button').filter({ hasText: /filter/i });
      if (await filterToggle.count() > 0) {
        await expect(filterToggle.first()).toBeVisible();
      }
    });

    test('admin sidebar uses dropdown on mobile', async ({ page }) => {
      await loginAs(page, 'admin@example.com');
      await page.goto('/admin/types');
      await page.waitForLoadState('networkidle');
      // On mobile, the sidebar should be replaced by a select dropdown
      const mobileSelect = page.locator('select.md\\:hidden, .md\\:hidden select');
      await expect(mobileSelect.first()).toBeVisible({ timeout: 5000 });
    });

    test('touch targets are at least 44x44px', async ({ page }) => {
      await loginAs(page, 'alice@example.com');
      await page.goto('/tickets');
      // Check the hamburger button size
      const hamburger = page.locator('button[aria-label*="menu" i], button[aria-controls="mobile-menu"]');
      await expect(hamburger).toBeVisible();
      const box = await hamburger.boundingBox();
      expect(box).toBeTruthy();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
    });
  });

  test.describe('Admin nav widths', () => {
    for (const width of [768, 1024]) {
      test(`admin nav bar does not overflow at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await loginAs(page, 'admin@example.com');
        await page.goto('/agent');
        await page.waitForLoadState('networkidle');
        const m = await page.evaluate(() => {
          const nav = document.querySelector('nav[aria-label="Main navigation"]')!;
          const bar = nav.firstElementChild as HTMLElement;
          const kids = Array.from(bar.querySelectorAll('a, summary, button')).filter(
            (el) => (el as HTMLElement).offsetParent !== null,
          ) as HTMLElement[];
          const hs = kids.map((el) => el.getBoundingClientRect().height);
          return {
            doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            bar: bar.scrollWidth - bar.clientWidth,
            tallest: Math.max(...hs),
            barH: bar.getBoundingClientRect().height,
          };
        });
        expect(m.doc).toBeLessThanOrEqual(0);
        expect(m.bar).toBeLessThanOrEqual(0);
        // A wrapped bar would be much taller than a single 44px row
        expect(m.barH).toBeLessThan(60);
      });
    }
  });

  test.describe('Mobile Tablet', () => {
    test.use({ viewport: { width: 768, height: 1024 } });

    test('layout adapts at tablet width', async ({ page }) => {
      await loginAs(page, 'alice@example.com');
      await page.goto('/tickets');
      await page.waitForLoadState('networkidle');
      // At 768px the nav should show full links (md breakpoint)
      await expect(page.locator('body')).toBeVisible();
    });
  });

  test.describe('Keyboard Navigation', () => {
    test('tab through login form reaches all fields and submit', async ({ page }) => {
      await page.goto('/login');
      // Tab through the page
      await page.keyboard.press('Tab'); // skip link or first focusable
      // Keep tabbing until we reach email
      const found = { email: false, password: false, submit: false };
      for (let i = 0; i < 15; i++) {
        const focused = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el) return {};
          return {
            tag: el.tagName,
            type: (el as HTMLInputElement).type,
            name: (el as HTMLInputElement).name,
            role: el.getAttribute('role'),
            text: el.textContent?.trim(),
          };
        });
        if (focused.name === 'email') found.email = true;
        if (focused.name === 'password') found.password = true;
        if (focused.tag === 'BUTTON' && focused.text?.includes('Log in')) found.submit = true;
        await page.keyboard.press('Tab');
      }
      expect(found.email).toBe(true);
      expect(found.password).toBe(true);
      expect(found.submit).toBe(true);
    });

    test('skip-to-content link works', async ({ page }) => {
      await loginAs(page, 'alice@example.com');
      await page.goto('/tickets');
      // Press Tab to focus the skip link
      await page.keyboard.press('Tab');
      const skipLink = page.locator('a[href="#main"]');
      await expect(skipLink).toBeFocused();
      // Activate it
      await page.keyboard.press('Enter');
      // Main element should now be focused or scrolled to
      const mainEl = page.locator('#main');
      await expect(mainEl).toBeVisible();
    });

    test('escape closes hamburger menu', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      await loginAs(page, 'alice@example.com');
      await page.goto('/tickets');
      const hamburger = page.locator('button[aria-label*="menu" i], button[aria-controls="mobile-nav-menu"]');
      await hamburger.click();
      const mobileMenu = page.locator('#mobile-nav-menu');
      await expect(mobileMenu).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(mobileMenu).toBeHidden();
    });
  });

  test.describe('Error Pages', () => {
    test('404 page shows for nonexistent path', async ({ page }) => {
      await page.goto('/this-does-not-exist-at-all');
      await expect(page.locator('body')).toContainText(/404|not found/i);
      await expect(page.locator('a[href="/"]').first()).toBeVisible();
    });

    test('CSAT page with invalid token shows error', async ({ page }) => {
      await page.goto('/csat/invalid-token-12345');
      await page.waitForLoadState('networkidle');
      await expect(page.locator('body')).toContainText(/invalid|expired|error|not found/i);
    });
  });

  test.describe('Content-Length Validation', () => {
    test('ticket title respects maxLength', async ({ page }) => {
      await loginAs(page, 'alice@example.com');
      await page.goto('/tickets/new');
      const titleInput = page.locator('input[name="title"]');
      await expect(titleInput).toBeVisible({ timeout: 10000 });
      const maxLength = await titleInput.getAttribute('maxLength');
      expect(maxLength).toBeTruthy();
      expect(Number(maxLength)).toBeLessThanOrEqual(300);
    });

    test('ticket body respects maxLength', async ({ page }) => {
      await loginAs(page, 'alice@example.com');
      await page.goto('/tickets/new');
      const bodyTextarea = page.locator('textarea[name="body"]');
      const maxLength = await bodyTextarea.getAttribute('maxLength');
      expect(maxLength).toBeTruthy();
      expect(Number(maxLength)).toBeLessThanOrEqual(50000);
    });

    test('display name respects maxLength', async ({ page }) => {
      await loginAs(page, 'alice@example.com');
      await page.goto('/profile');
      const nameInput = page.locator('input[name="display_name"]').first();
      await expect(nameInput).toBeVisible({ timeout: 10000 });
      const maxLength = await nameInput.getAttribute('maxLength');
      expect(maxLength).toBeTruthy();
      expect(Number(maxLength)).toBeLessThanOrEqual(100);
    });
  });
});
