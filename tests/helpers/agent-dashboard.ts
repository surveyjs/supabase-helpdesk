import { expect, type Locator, type Page } from '@playwright/test';

/** "All Filters", or "All Filters: N" while N filters are set. */
const ALL_FILTERS = /^All Filters(: \d+)?$/;

/**
 * Wait until the /agent SurveyJS Filter control has rendered (it loads on the
 * client only) and return it. The control is always shown: a bar of filter
 * chips, "All Filters" (a dialog with every field), presets, Save as and Clear All.
 */
export async function waitForFilterControl(page: Page): Promise<Locator> {
  const filters = page.getByTestId('filter-survey');
  await expect(filters.getByRole('button', { name: ALL_FILTERS })).toBeVisible({ timeout: 10000 });
  return filters;
}

/** Open the Filter control's "All Filters" dialog, which lists every field, and return it. */
export async function openAllFilters(page: Page): Promise<Locator> {
  const filters = await waitForFilterControl(page);
  await filters.getByRole('button', { name: ALL_FILTERS }).click();
  const modal = filters.locator('.sd-filter-modal');
  await expect(modal).toBeVisible();
  return modal;
}

/**
 * Wait for the agent dashboard to render the selected filters. The filter
 * control applies a change with router.replace, and the URL changes once the
 * RSC render of /agent?<filters> has streamed in: ~0.4 s with one worker,
 * ~0.65-1.3 s with four workers sharing the server, with one 14 s outlier seen
 * under load on the 2-vCPU CI runner, so allow well past toHaveURL's 5 s default.
 */
export async function expectAgentFilters(page: Page, url: RegExp) {
  await expect(page).toHaveURL(url, { timeout: 20000 });
}
