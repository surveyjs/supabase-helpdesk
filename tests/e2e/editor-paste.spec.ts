import { test, expect } from './fixtures';
import { loginViaForm } from '../helpers/auth';

test.describe('Markdown editor paste (#146)', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('pasting rich text inserts its plain text, not its HTML', async ({ page }) => {
    await loginViaForm(page, 'alice@example.com');
    await page.goto('/tickets/new');
    const textarea = page.locator('[data-testid="markdown-editor"] textarea[name="textarea"]');
    await expect(textarea).toBeVisible({ timeout: 20000 });

    // What a browser puts on the clipboard when the user copies part of a page.
    await page.evaluate(async () => {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob(['Copied title'], { type: 'text/plain' }),
          'text/html': new Blob(['<h1 class="text-2xl">Copied title</h1>'], { type: 'text/html' }),
        }),
      ]);
    });

    await textarea.click();
    await page.keyboard.press('ControlOrMeta+V');

    await expect(textarea).toHaveValue('Copied title');
    await expect(page.locator('textarea[name="body"]')).toHaveValue('Copied title');
  });
});
