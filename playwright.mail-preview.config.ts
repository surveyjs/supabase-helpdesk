// Email end-to-end checks against a running helpdesk with GreenMail (tests/mail-preview/README.md).
// No build and no web server: start the stack first. The tests share the mailbox settings,
// so they run one at a time. Not part of CI.
import { defineConfig, devices } from '@playwright/test';
import { APP_URL } from './tests/mail-preview/env';

export default defineConfig({
  testDir: './tests/mail-preview',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  // Waits for mail processing (about 60 s) and notifications (about 90 s) add up in one test.
  timeout: 300_000,
  use: {
    baseURL: APP_URL,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
