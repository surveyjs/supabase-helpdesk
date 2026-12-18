import { expect, type Page } from '@playwright/test';

export async function openViewsFilters(page: Page) {
  const panel = page.getByTestId('views-and-filters-panel');
  const toggle = page.getByTestId('show-filters-btn');
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await expect(panel).toBeVisible({ timeout: 10000 });
}

/** Wait for the agent dashboard to render the selected filters. */
export async function expectAgentFilters(page: Page, url: RegExp) {
  await expect(page).toHaveURL(url, { timeout: 20000 });
}
