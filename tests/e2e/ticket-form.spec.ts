import { test, expect } from './fixtures';
import { loginViaForm } from '../helpers/auth';

test.describe('New ticket form', () => {
  // #143: a server-side validation error must not clear what the user typed.
  test('keeps the entered values when the description is empty', async ({ page }) => {
    await loginViaForm(page, 'alice@example.com');
    await page.goto('/tickets/new');
    await expect(page.locator('.rc-md-editor').first()).toBeVisible({ timeout: 20000 });

    const title = `Keep my title ${Date.now()}`;
    await page.getByLabel('Title').fill(title);
    await page.getByLabel('Urgency').selectOption('high');
    await page.getByTestId('create-ticket-btn').click();

    await expect(page.getByText('Body is required.')).toBeVisible();
    await expect(page).toHaveURL(/\/tickets\/new/);
    await expect(page.getByLabel('Title')).toHaveValue(title);
    await expect(page.getByLabel('Urgency')).toHaveValue('high');
  });
});
