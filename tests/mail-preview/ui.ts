// Browser helpers for the mail-preview suite: login and the Admin › Email page.
import { expect, type Locator, type Page } from '@playwright/test';
import { must, svc } from './helpers';

/** Email/password login (same steps as tests/helpers/auth.ts, with this suite's service client). */
export async function login(page: Page, email: string, password = 'Password123') {
  must('clear login throttle', await svc().from('login_attempts').delete().eq('email', email.toLowerCase()));
  await page.context().clearCookies();
  await page.goto('/login');
  await expect(page.getByLabel('Email')).toBeVisible({ timeout: 15_000 });
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL((u) => u.pathname === '/tickets' || u.pathname === '/agent', { timeout: 20_000 });
  await page.waitForLoadState('load');
  await page.context().addCookies([{ name: 'hd_dn_prompt_dismissed', value: '1', url: page.url() }]);
}

export const incomingForm = (page: Page) => page.getByTestId('incoming-mail-survey-form');
export const smtpForm = (page: Page) => page.getByTestId('email-smtp-survey-form');

export async function openEmailPage(page: Page) {
  await page.goto('/admin/email');
  await expect(page.getByRole('heading', { name: 'Incoming mail', exact: true })).toBeVisible({ timeout: 20_000 });
  // Hydrated SurveyJS form: the mode choices render.
  await expect(incomingForm(page).getByText('Webhook', { exact: true })).toBeVisible({ timeout: 20_000 });
}

export type ImapForm = {
  host?: string; port?: number; tls?: boolean; username?: string; password?: string;
  fetchMode?: 'poll' | 'idle'; pollSeconds?: number;
};

export async function chooseMode(page: Page, mode: 'off' | 'imap' | 'webhook') {
  const label = { off: 'Off', imap: 'From a mailbox (IMAP)', webhook: 'Webhook' }[mode];
  await incomingForm(page).getByText(label, { exact: true }).click();
}

async function setText(field: Locator, value: string) {
  await field.fill(value);
  await expect(field).toHaveValue(value);
}

/** Types the given IMAP fields (mode must already be IMAP). */
export async function fillImap(page: Page, f: ImapForm) {
  const form = incomingForm(page);
  if (f.host !== undefined) await setText(form.getByRole('textbox', { name: 'IMAP server' }), f.host);
  if (f.port !== undefined) await setText(form.getByRole('spinbutton', { name: 'Port' }), String(f.port));
  if (f.tls !== undefined) {
    const tls = form.getByRole('checkbox', { name: 'Use TLS' });
    if ((await tls.isChecked()) !== f.tls) await form.getByText('Use TLS', { exact: true }).click();
    await expect(tls).toBeChecked({ checked: f.tls });
  }
  if (f.username !== undefined) await setText(form.getByRole('textbox', { name: 'Username' }), f.username);
  if (f.password !== undefined) await setText(form.getByLabel('Password'), f.password);
  if (f.fetchMode !== undefined) {
    await form.getByText(f.fetchMode === 'poll' ? 'Check every N seconds' : 'Instantly (keep the connection open)', { exact: true }).click();
  }
  if (f.pollSeconds !== undefined) {
    await setText(form.getByRole('spinbutton', { name: 'Seconds between checks' }), String(f.pollSeconds));
  }
}

export const startChoice = (page: Page) => incomingForm(page).getByText('Only mail that arrives from now on', { exact: true });

/** Picks the start choice: 'now', or 'since' with a YYYY-MM-DD date. */
export async function chooseStart(page: Page, mode: 'now' | 'since', since?: string) {
  const form = incomingForm(page);
  await expect(startChoice(page)).toBeVisible();
  if (mode === 'now') {
    await startChoice(page).click();
  } else {
    await form.getByText('Unprocessed mail received since', { exact: true }).click();
    const date = form.getByLabel('Start date');
    await expect(date).toBeVisible();
    await date.fill(since!);
    await expect(date).toHaveValue(since!);
  }
}

/** Clicks Save changes and waits for the result line; returns its text. */
export async function saveIncoming(page: Page): Promise<string> {
  const status = incomingForm(page).locator('p[aria-live="polite"]');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(status).toHaveText(/saved|No changes|Error/i, { timeout: 30_000 });
  return (await status.textContent()) ?? '';
}

export async function saveIncomingOk(page: Page) {
  const text = await saveIncoming(page);
  expect(text, 'incoming mail save result').toMatch(/Incoming mail settings saved\.|No changes to save\./);
}
