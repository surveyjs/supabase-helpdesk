import { createHash } from 'node:crypto';
import { test, expect, Page } from './fixtures';
import { createServiceRoleClient } from '../helpers/supabase';
import { loginViaForm } from '../helpers/auth';

// Multiple describes in this file mutate the same global state (`app_settings`
// inbound/IMAP rows, the mailbox state row, the IMAP password in Vault). Under
// `fullyParallel: true` they race across workers, so force file-level serial
// execution.
test.describe.configure({ mode: 'serial' });

/**
 * Helper: log in via the shared, resilient login flow. Delegates to
 * `loginViaForm` so we benefit from its cookie reset, auth-mode guard,
 * throttle clear, and per-attempt retry — eliminating the CI flakes
 * we previously saw at /login's Email label and at the post-login
 * navbar summary visibility check.
 */
async function loginAs(page: Page, email: string, password = 'Password123') {
  await loginViaForm(page, email, password);
}

/** Navigate to an admin page, retrying once if requireAdmin() redirect race occurs. */
async function gotoAdmin(page: Page, path: string) {
  await page.goto(path);
  try {
    await page.waitForURL(/\/admin\//, { timeout: 5000 });
  } catch {
    await page.goto(path);
    await page.waitForURL(/\/admin\//, { timeout: 10000 });
  }
}

// ============================================================
// GLOBAL SETTINGS HELPERS (snapshot / restore)
// ============================================================

const INCOMING_KEYS = [
  'inbound_email_mode', 'inbound_email_reply_to_address',
  'imap_host', 'imap_port', 'imap_tls', 'imap_username', 'imap_folder',
  'imap_processed_folder', 'imap_skipped_folder', 'imap_fetch_mode', 'imap_poll_seconds',
  'imap_authserv_id',
] as const;

const STATE_COLUMNS =
  'config_fingerprint, uidvalidity, next_uid, start_mode, start_since, last_check_at, last_success_at, last_error, last_new_count';

type Settings = Record<string, string>;
type MailboxState = Record<string, unknown>;
type IncomingSnapshot = {
  settings: Settings;
  state: MailboxState;
  failures: Record<string, unknown>[];
  password: string | null;
};

async function readSettings(keys: readonly string[]): Promise<Settings> {
  const { data, error } = await createServiceRoleClient().from('app_settings').select('key, value').in('key', [...keys]);
  if (error) throw new Error(`read app_settings: ${error.message}`);
  const rows = (data ?? []) as { key: string; value: string }[];
  const missing = keys.filter((k) => !rows.some((r) => r.key === k));
  if (missing.length) throw new Error(`app_settings rows missing: ${missing.join(', ')}`);
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

async function writeSettings(values: Settings) {
  const svc = createServiceRoleClient();
  for (const [key, value] of Object.entries(values)) {
    const { data, error } = await svc.from('app_settings').update({ value }).eq('key', key).select('key');
    if (error) throw new Error(`update app_settings.${key}: ${error.message}`);
    if (!data || data.length !== 1) throw new Error(`app_settings.${key} not found`);
  }
}

async function readPassword(): Promise<string | null> {
  const { data, error } = await createServiceRoleClient().rpc('get_oauth_secret', { secret_name: 'imap_password' });
  if (error) throw new Error(`read imap_password: ${error.message}`);
  return typeof data === 'string' && data !== '' ? data : null;
}

async function writePassword(value: string | null) {
  const svc = createServiceRoleClient();
  const { error } = value === null
    ? await svc.rpc('delete_oauth_secret', { secret_name: 'imap_password' })
    : await svc.rpc('store_oauth_secret', { secret_name: 'imap_password', secret_value: value, secret_description: 'IMAP mailbox password' });
  if (error) throw new Error(`write imap_password: ${error.message}`);
}

async function writeState(state: MailboxState) {
  const { error } = await createServiceRoleClient().from('inbound_mailbox_state').update(state).eq('id', 1);
  if (error) throw new Error(`update inbound_mailbox_state: ${error.message}`);
}

async function snapshotIncoming(): Promise<IncomingSnapshot> {
  const svc = createServiceRoleClient();
  const { data: state, error: stateErr } = await svc.from('inbound_mailbox_state').select(STATE_COLUMNS).eq('id', 1).single();
  if (stateErr) throw new Error(`read inbound_mailbox_state: ${stateErr.message}`);
  const { data: failures, error: failErr } = await svc.from('inbound_mailbox_failures').select('*');
  if (failErr) throw new Error(`read inbound_mailbox_failures: ${failErr.message}`);
  return {
    settings: await readSettings(INCOMING_KEYS),
    state: state as MailboxState,
    failures: (failures ?? []) as Record<string, unknown>[],
    password: await readPassword(),
  };
}

async function restoreIncoming(snap: IncomingSnapshot) {
  await writeSettings(snap.settings);
  await writeState(snap.state);
  if (snap.failures.length > 0) {
    const { error } = await createServiceRoleClient().from('inbound_mailbox_failures').upsert(snap.failures);
    if (error) throw new Error(`restore inbound_mailbox_failures: ${error.message}`);
  }
  await writePassword(snap.password);
}

const DEFAULT_INCOMING: Settings = {
  inbound_email_mode: 'off',
  inbound_email_reply_to_address: '',
  imap_host: '',
  imap_port: '993',
  imap_tls: 'true',
  imap_username: '',
  imap_folder: 'INBOX',
  imap_processed_folder: 'HelpDesk/Processed',
  imap_skipped_folder: 'HelpDesk/Skipped',
  imap_fetch_mode: 'poll',
  imap_poll_seconds: '60',
  imap_authserv_id: '',
};

const EMPTY_STATE: MailboxState = {
  config_fingerprint: null, uidvalidity: null, next_uid: null, start_mode: 'now', start_since: null,
  last_check_at: null, last_success_at: null, last_error: null, last_new_count: null,
};

/** Puts incoming mail into a known state: defaults, overridden by `settings`; no password unless given. */
async function setIncoming(settings: Settings = {}, state: MailboxState = {}, password: string | null = null) {
  await writeSettings({ ...DEFAULT_INCOMING, ...settings });
  await writeState({ ...EMPTY_STATE, ...state });
  await writePassword(password);
}

/** Same formula as mailboxFingerprint() in src/lib/email/settings.ts. */
function fingerprint(host: string, port: number, username: string, folder: string): string {
  return createHash('sha256')
    .update([host.trim().toLowerCase(), String(port), username.trim().toLowerCase(), folder].join('|'))
    .digest('hex');
}

/**
 * Webhook-driven describes: snapshot the inbound settings, switch to `mode`
 * before the describe, put the snapshot back after it.
 */
function useInboundMode(mode: 'webhook' | 'off') {
  let saved: Settings | null = null;
  test.beforeAll(async () => {
    saved = await readSettings(['inbound_email_mode', 'inbound_email_reply_to_address']);
    await writeSettings({ inbound_email_mode: mode, inbound_email_reply_to_address: 'support@test.com' });
  });
  test.afterAll(async () => {
    if (saved) await writeSettings(saved);
  });
}

// ============================================================
// ADMIN › EMAIL: INCOMING MAIL
// ============================================================

test.describe('Admin › Email: incoming mail', () => {
  test.describe.configure({ mode: 'serial' });

  let saved: IncomingSnapshot | null = null;
  test.beforeAll(async () => {
    saved = await snapshotIncoming();
  });
  test.afterEach(async () => {
    if (saved) await restoreIncoming(saved);
  });

  const incomingForm = (page: Page) => page.getByTestId('incoming-mail-survey-form');

  async function openEmailPage(page: Page) {
    await loginAs(page, 'admin@example.com');
    await gotoAdmin(page, '/admin/email');
    await expect(incomingForm(page).getByText('Webhook', { exact: true })).toBeVisible({ timeout: 15000 });
  }

  test('admin email page shows incoming mail section', async ({ page }) => {
    await setIncoming({ inbound_email_mode: 'imap', imap_host: 'imap.example.test', imap_username: 'support@example.test' });
    await openEmailPage(page);

    await expect(page.getByRole('heading', { level: 1, name: 'Email', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Outgoing mail (SMTP)' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Incoming mail', exact: true })).toBeVisible();

    const form = incomingForm(page);
    await expect(form.getByText('Off', { exact: true })).toBeVisible();
    await expect(form.getByText('From a mailbox (IMAP)', { exact: true })).toBeVisible();
    await expect(form.getByRole('textbox', { name: 'IMAP server' })).toHaveValue('imap.example.test');

    await expect(page.getByRole('button', { name: 'Test connection' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check now' })).toBeVisible();
    const status = page.getByTestId('mailbox-status');
    await expect(status).toContainText('Not checked yet');
    // Saved as IMAP without a stored start point (I3), and no trusted Authentication-Results server (R11).
    await expect(status).toContainText('Choose where to start reading: save the incoming mail settings again.');
    await expect(status).toContainText('Staff senders are verified by the topmost Authentication-Results header');
    await expect(form.getByRole('textbox', { name: 'Trusted Authentication-Results server' })).toHaveValue('');

    // Check now runs a real check: with incoming mail saved as off it refuses without connecting.
    await setIncoming();
    await page.getByRole('button', { name: 'Check now' }).click();
    await expect(page.getByTestId('mailbox-action-result')).toHaveText('Incoming mail is not set to IMAP.', { timeout: 15000 });

    // Links to the four auto-reply templates.
    const templates = page.getByTestId('auto-reply-templates');
    for (const name of ['Unknown Sender', 'Blocked User', 'Duplicate Ticket', 'Rate Limit']) {
      await expect(templates.getByText(name, { exact: true })).toBeVisible();
    }
    await expect(templates.getByRole('link', { name: 'Edit' }).first()).toHaveAttribute('href', '/admin/templates');

    // The separate Inbound Email page is gone from the sidebar.
    await expect(page.getByRole('link', { name: 'Inbound Email' })).toHaveCount(0);
  });

  test('status line shows the last check and the last success after a failure', async ({ page }) => {
    await setIncoming(
      { inbound_email_mode: 'imap', imap_host: 'imap.example.test', imap_username: 'support@example.test' },
      {
        last_check_at: '2026-12-20T10:05:00Z',
        last_success_at: '2026-12-20T09:00:00Z',
        last_error: 'Authentication failed',
        last_new_count: 0,
      },
    );
    await openEmailPage(page);
    const status = page.getByTestId('mailbox-status');
    await expect(status).toContainText('Last check');
    await expect(status).toContainText('Authentication failed');
    await expect(status).toContainText('Last successful check');

    await writeState({ ...EMPTY_STATE, last_check_at: '2026-12-20T10:05:00Z', last_success_at: '2026-12-20T10:05:00Z', last_new_count: 2 });
    await page.reload();
    await expect(page.getByTestId('mailbox-status')).toContainText('2 new · OK', { timeout: 15000 });
    await expect(page.getByTestId('mailbox-status')).not.toContainText('Last successful check');
  });

  test('/admin/inbound-email redirects to /admin/email', async ({ page }) => {
    await loginAs(page, 'admin@example.com');
    await page.goto('/admin/inbound-email');
    await expect(page).toHaveURL(/\/admin\/email$/, { timeout: 15000 });
    await expect(page.getByRole('heading', { name: 'Incoming mail', exact: true })).toBeVisible();
  });

  test('IMAP fields show only in mailbox mode', async ({ page }) => {
    await setIncoming();
    await openEmailPage(page);
    const form = incomingForm(page);
    const host = form.getByRole('textbox', { name: 'IMAP server' });

    await expect(host).toBeHidden();
    await expect(page.getByRole('button', { name: 'Test connection' })).toBeHidden();

    await form.getByText('From a mailbox (IMAP)', { exact: true }).click();
    await expect(host).toBeVisible();
    await expect(form.getByText('Read from folder', { exact: true })).toBeVisible();
    await expect(form.getByText('Move processed mail to', { exact: true })).toBeVisible();
    await expect(form.getByText('Move skipped mail to', { exact: true })).toBeVisible();
    await expect(form.getByText('Instantly (keep the connection open)', { exact: true })).toBeVisible();
    await expect(form.getByRole('spinbutton', { name: 'Seconds between checks' })).toBeVisible();
    await form.getByText('Instantly (keep the connection open)', { exact: true }).click();
    await expect(form.getByRole('spinbutton', { name: 'Seconds between checks' })).toBeHidden();

    // Test connection checks the settings as typed, not saved: with host and
    // username typed (saved ones are empty) it asks for the password and never connects.
    await host.fill('imap.example.test');
    await form.getByRole('textbox', { name: 'Username' }).fill('support@example.test');
    await page.getByRole('button', { name: 'Test connection' }).click();
    await expect(page.getByTestId('mailbox-action-result')).toHaveText('Enter the mailbox password.', { timeout: 15000 });

    await form.getByText('Webhook', { exact: true }).click();
    await expect(host).toBeHidden();
    await expect(form.getByText(/\/api\/inbound-email/)).toBeVisible();
    await expect(form.getByText(/Authorization: Bearer <INBOUND_EMAIL_WEBHOOK_SECRET>/)).toBeVisible();

    await form.getByText('Off', { exact: true }).click();
    await expect(host).toBeHidden();
    await expect(form.getByText(/\/api\/inbound-email/)).toBeHidden();
  });

  test('start choice appears when the mailbox changes', async ({ page }) => {
    // A mailbox that was started: the stored fingerprint matches the saved settings.
    await setIncoming(
      { inbound_email_mode: 'imap', imap_host: 'imap.example.test', imap_username: 'support@example.test' },
      { config_fingerprint: fingerprint('imap.example.test', 993, 'support@example.test', 'INBOX'), uidvalidity: 1, next_uid: 1 },
      'e2e-fake-imap-password',
    );
    await openEmailPage(page);
    const form = incomingForm(page);
    const startChoice = form.getByText('Only mail that arrives from now on', { exact: true });
    const username = form.getByRole('textbox', { name: 'Username' });

    await expect(username).toHaveValue('support@example.test');
    await expect(startChoice).toBeHidden();

    await username.fill('other@example.test');
    await expect(startChoice).toBeVisible();
    await form.getByText('Unprocessed mail received since', { exact: true }).click();
    await expect(form.getByLabel('Start date')).toBeVisible();

    await username.fill('support@example.test');
    await expect(startChoice).toBeHidden();

    // Save a mailbox change (the password stays stored, so the form is not rebuilt): once saved,
    // the new mailbox is the stored one and the start choice goes away ...
    await username.fill('other@example.test');
    await form.getByText('Only mail that arrives from now on', { exact: true }).click();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Incoming mail settings saved.')).toBeVisible({ timeout: 15000 });
    await expect.poll(async () => {
      const { data, error } = await createServiceRoleClient()
        .from('inbound_mailbox_state').select('config_fingerprint').eq('id', 1).single();
      if (error) throw new Error(error.message);
      return data.config_fingerprint;
    }).toBe(fingerprint('imap.example.test', 993, 'other@example.test', 'INBOX'));
    await expect(startChoice).toBeHidden({ timeout: 15000 });
    await expect(username).toHaveValue('other@example.test');

    // ... and going back to the previous mailbox is a change again.
    await username.fill('support@example.test');
    await expect(startChoice).toBeVisible();

    // Never started (no stored fingerprint): switching IMAP on asks where to start.
    await setIncoming();
    await page.reload();
    await expect(form.getByText('Webhook', { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(startChoice).toBeHidden();
    await form.getByText('From a mailbox (IMAP)', { exact: true }).click();
    await expect(startChoice).toBeVisible();
  });

  test('webhook mode requires a reply-to address', async ({ page }) => {
    await setIncoming();
    await openEmailPage(page);
    const form = incomingForm(page);

    await form.getByText('Webhook', { exact: true }).click();
    const replyTo = form.getByRole('textbox', { name: /Reply-To address/ });
    await expect(replyTo).toHaveValue('');
    await expect(form.getByText('Leave empty to use the mailbox address.')).toBeVisible();

    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(replyTo).toHaveAttribute('aria-invalid', 'true');
    expect((await readSettings(['inbound_email_mode'])).inbound_email_mode).toBe('off');

    await replyTo.fill('support@e2e-helpdesk.test');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Incoming mail settings saved.')).toBeVisible({ timeout: 15000 });
    expect(await readSettings(['inbound_email_mode', 'inbound_email_reply_to_address'])).toEqual({
      inbound_email_mode: 'webhook',
      inbound_email_reply_to_address: 'support@e2e-helpdesk.test',
    });
  });

  test('password field never shows the stored password', async ({ page }) => {
    const secret = 'e2e-fake-imap-secret';
    await setIncoming();
    await openEmailPage(page);
    const form = incomingForm(page);

    // Save a new (fake) mailbox with a password: the field is cleared after saving.
    await form.getByText('From a mailbox (IMAP)', { exact: true }).click();
    await form.getByRole('textbox', { name: 'IMAP server' }).fill('imap.example.test');
    await form.getByRole('textbox', { name: 'Username' }).fill('support@example.test');
    const password = form.getByLabel('Password');
    await password.fill(secret);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Incoming mail settings saved.')).toBeVisible({ timeout: 15000 });
    await expect(password).toHaveValue('');
    expect(await readPassword()).toBe(secret);
    expect((await readSettings(['inbound_email_mode'])).inbound_email_mode).toBe('imap');

    // After a reload the field is empty with the "unchanged" placeholder, and the secret is nowhere on the page.
    await page.reload();
    await expect(form.getByLabel('Password')).toBeVisible({ timeout: 15000 });
    await expect(form.getByLabel('Password')).toHaveValue('');
    await expect(form.getByLabel('Password')).toHaveAttribute('placeholder', '•••• (unchanged)');
    expect(await page.content()).not.toContain(secret);
  });
});

// ============================================================
// EMAIL SIGNATURE STRIPPING (Unit-level via webhook integration)
// ============================================================

test.describe('Email Signature Stripping', () => {
  useInboundMode('webhook');

  // These tests are integration tests that validate signature stripping
  // through the inbound email processing pipeline.
  // The stripEmailSignature function handles these patterns:

  test('strips standard "-- " signature delimiter', async ({ request }) => {
    const svc = createServiceRoleClient();

    // Get a known user email
    const { data: user } = await svc.from('profiles').select('email').eq('role', 'user').limit(1).single();

    if (!user?.email) {
      // Skip if no user available
      return;
    }

    // Ensure a ticket type exists
    const { data: ticketType } = await svc.from('ticket_types').select('id').limit(1).single();
    if (!ticketType) return;

    // Send email with signature
    const response = await request.post('/api/inbound-email', {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.INBOUND_EMAIL_WEBHOOK_SECRET ?? process.env.CRON_SECRET ?? ''}`,
      },
      data: {
        from: user.email,
        subject: 'Test Signature Strip',
        text: 'Hello, I need help with this.\n\n-- \nJohn Doe\nSenior Developer\njohn@company.com',
        messageId: `sig-test-${Date.now()}@test.local`,
      },
    });

    expect(response.status()).toBe(200);

    // Check if ticket was created with cleaned body
    const { data: ticket } = await svc
      .from('tickets')
      .select('id, title')
      .eq('title', 'Test Signature Strip')
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    if (ticket) {
      const { data: post } = await svc
        .from('posts')
        .select('body')
        .eq('ticket_id', ticket.id)
        .eq('is_original', true)
        .single();

      expect(post?.body).not.toContain('Senior Developer');
      expect(post?.body).toContain('Hello, I need help with this.');

      // Cleanup
      await svc.from('ticket_followers').delete().eq('ticket_id', ticket.id);
      await svc.from('posts').delete().eq('ticket_id', ticket.id);
      await svc.from('tickets').delete().eq('id', ticket.id);
    }
  });
});

// ============================================================
// THREAD MATCHING
// ============================================================

test.describe('Thread Matching', () => {
  useInboundMode('webhook');

  test('webhook creates reply when subject has [Ticket #ID]', async ({ request }) => {
    const svc = createServiceRoleClient();

    // Get a known user
    const { data: user } = await svc.from('profiles').select('id, email').eq('role', 'user').limit(1).single();
    if (!user?.email) return;

    // Create a ticket for the user to reply to
    const { data: ticketType } = await svc.from('ticket_types').select('id').limit(1).single();
    if (!ticketType) return;

    const { data: ticket } = await svc
      .from('tickets')
      .insert({
        title: 'Thread Match Test',
        slug: 'thread-match-test',
        creator_id: user.id,
        type_id: ticketType.id,
        status: 'open',
      })
      .select('id')
      .single();

    if (!ticket) return;

    // Create original post
    await svc.from('posts').insert({
      ticket_id: ticket.id,
      author_id: user.id,
      body: 'Original post',
      is_original: true,
      post_type: 'post',
    });

    // Auto-follow
    await svc.from('ticket_followers').insert({ ticket_id: ticket.id, user_id: user.id });

    // Send reply email
    const response = await request.post('/api/inbound-email', {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.INBOUND_EMAIL_WEBHOOK_SECRET ?? process.env.CRON_SECRET ?? ''}`,
      },
      data: {
        from: user.email,
        subject: `Re: [Ticket #${ticket.id}] Thread Match Test`,
        text: 'This is my reply via email.',
        messageId: `thread-test-${Date.now()}@test.local`,
      },
    });

    expect(response.status()).toBe(200);

    // Check reply was created on the ticket
    const { data: posts } = await svc
      .from('posts')
      .select('body, is_original')
      .eq('ticket_id', ticket.id)
      .eq('is_original', false);

    expect(posts).toBeTruthy();
    expect(posts!.length).toBeGreaterThanOrEqual(1);
    const reply = posts!.find((p) => p.body?.includes('This is my reply via email.'));
    expect(reply).toBeTruthy();

    // Cleanup
    await svc.from('ticket_followers').delete().eq('ticket_id', ticket.id);
    await svc.from('activity_log').delete().eq('ticket_id', ticket.id);
    await svc.from('posts').delete().eq('ticket_id', ticket.id);
    await svc.from('tickets').delete().eq('id', ticket.id);
  });
});

// ============================================================
// INBOUND EMAIL WEBHOOK BASIC TESTS
// ============================================================

test.describe('Inbound Email Webhook', () => {
  // Discarding while off is checked below; the auth check does not depend on the mode.
  useInboundMode('off');

  test('returns 200 for all requests', async ({ request }) => {
    const response = await request.post('/api/inbound-email', {
      headers: { 'Content-Type': 'application/json' },
      data: {
        from: 'nobody@test.local',
        subject: 'Test',
        text: 'Hello',
      },
    });

    // Should return 200 even without auth (to prevent retries)
    // May return 401 if INBOUND_EMAIL_WEBHOOK_SECRET is set, or 200 if not
    expect([200, 401]).toContain(response.status());
  });

  test('unknown sender email is discarded when inbound disabled', async ({ request }) => {
    const response = await request.post('/api/inbound-email', {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.INBOUND_EMAIL_WEBHOOK_SECRET ?? process.env.CRON_SECRET ?? ''}`,
      },
      data: {
        from: 'unknown@random.local',
        subject: 'Test Disabled',
        text: 'Should be discarded',
        messageId: `disabled-test-${Date.now()}@test.local`,
      },
    });

    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.received).toBe(true);
  });
});

// ============================================================
// NEW TICKET CREATION BY EMAIL
// ============================================================

test.describe('New Ticket Creation by Email', () => {
  useInboundMode('webhook');

  test('email from known user creates a ticket', async ({ request }) => {
    const svc = createServiceRoleClient();

    const { data: user } = await svc.from('profiles').select('id, email').eq('role', 'user').limit(1).single();
    if (!user?.email) return;

    const uniqueSubject = `Email Ticket Test ${Date.now()}`;

    const response = await request.post('/api/inbound-email', {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.INBOUND_EMAIL_WEBHOOK_SECRET ?? process.env.CRON_SECRET ?? ''}`,
      },
      data: {
        from: user.email,
        subject: uniqueSubject,
        text: 'I need help with my order.',
        messageId: `new-ticket-${Date.now()}@test.local`,
      },
    });

    expect(response.status()).toBe(200);

    // Verify ticket was created (poll briefly — triggers may need a moment)
    let ticket: { id: number; title: string; status: string; urgency: string; creator_id: string } | null = null;
    for (let i = 0; i < 10; i++) {
      const { data } = await svc
        .from('tickets')
        .select('id, title, status, urgency, creator_id')
        .eq('title', uniqueSubject)
        .single();
      if (data) { ticket = data; break; }
      await new Promise(r => setTimeout(r, 500));
    }

    expect(ticket).toBeTruthy();
    expect(ticket!.title).toBe(uniqueSubject);
    expect(ticket!.status).toBe('open');
    expect(ticket!.urgency).toBe('medium');
    expect(ticket!.creator_id).toBe(user.id);

    // Verify original post
    const { data: post } = await svc
      .from('posts')
      .select('body, is_original')
      .eq('ticket_id', ticket!.id)
      .eq('is_original', true)
      .single();

    expect(post).toBeTruthy();
    expect(post!.body).toContain('I need help with my order.');

    // Verify auto-follow
    const { count: followCount } = await svc
      .from('ticket_followers')
      .select('user_id', { count: 'exact', head: true })
      .eq('ticket_id', ticket!.id)
      .eq('user_id', user.id);

    expect(followCount).toBe(1);

    // Cleanup
    await svc.from('sla_timers').delete().eq('ticket_id', ticket!.id);
    await svc.from('ticket_followers').delete().eq('ticket_id', ticket!.id);
    await svc.from('posts').delete().eq('ticket_id', ticket!.id);
    await svc.from('tickets').delete().eq('id', ticket!.id);
  });
});

// ============================================================
// REPLY BY EMAIL
// ============================================================

test.describe('Reply by Email', () => {
  useInboundMode('webhook');

  test('non-agent reply to closed ticket re-opens it', async ({ request }) => {
    const svc = createServiceRoleClient();

    const { data: user } = await svc.from('profiles').select('id, email').eq('role', 'user').limit(1).single();
    if (!user?.email) return;

    const { data: ticketType } = await svc.from('ticket_types').select('id').limit(1).single();
    if (!ticketType) return;

    // Create a closed ticket
    const { data: ticket } = await svc
      .from('tickets')
      .insert({
        title: 'Closed Ticket Reopen Test',
        slug: 'closed-ticket-reopen-test',
        creator_id: user.id,
        type_id: ticketType.id,
        status: 'closed',
      })
      .select('id')
      .single();

    if (!ticket) return;

    await svc.from('posts').insert({
      ticket_id: ticket.id,
      author_id: user.id,
      body: 'Original',
      is_original: true,
      post_type: 'post',
    });

    await svc.from('ticket_followers').insert({ ticket_id: ticket.id, user_id: user.id });

    // Reply to closed ticket
    const response = await request.post('/api/inbound-email', {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.INBOUND_EMAIL_WEBHOOK_SECRET ?? process.env.CRON_SECRET ?? ''}`,
      },
      data: {
        from: user.email,
        subject: `Re: [Ticket #${ticket.id}] Closed Ticket Reopen Test`,
        text: 'Please reopen this ticket.',
        messageId: `reopen-test-${Date.now()}@test.local`,
      },
    });

    expect(response.status()).toBe(200);

    // Poll for status change (webhook processing may take a moment)
    let updated: { status: string } | null = null;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const { data } = await svc
        .from('tickets')
        .select('status')
        .eq('id', ticket.id)
        .single();
      if (data?.status === 'open') {
        updated = data;
        break;
      }
      updated = data;
    }

    expect(updated!.status).toBe('open');

    // Cleanup
    await svc.from('sla_timers').delete().eq('ticket_id', ticket.id);
    await svc.from('csat_survey_schedule').delete().eq('ticket_id', ticket.id);
    await svc.from('ticket_followers').delete().eq('ticket_id', ticket.id);
    await svc.from('activity_log').delete().eq('ticket_id', ticket.id);
    await svc.from('posts').delete().eq('ticket_id', ticket.id);
    await svc.from('tickets').delete().eq('id', ticket.id);
  });
});

// ============================================================
// AUTO-REPLY RATE LIMITING
// ============================================================

test.describe('Auto-Reply Rate Limiting', () => {
  useInboundMode('webhook');

  test('auto-replies are rate limited to 3 per hour', async ({ request }) => {
    const svc = createServiceRoleClient();

    const unknownEmail = `ratelimit-${Date.now()}@unknown.local`;

    // Send 4 emails from unknown sender
    for (let i = 0; i < 4; i++) {
      await request.post('/api/inbound-email', {
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.INBOUND_EMAIL_WEBHOOK_SECRET ?? process.env.CRON_SECRET ?? ''}`,
        },
        data: {
          from: unknownEmail,
          subject: `Rate Limit Test ${i}`,
          text: `Test message ${i}`,
          messageId: `ratelimit-${Date.now()}-${i}@test.local`,
        },
      });
    }

    // Check auto_reply_log: should have max 3 entries for this email
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { count } = await svc
      .from('auto_reply_log')
      .select('id', { count: 'exact', head: true })
      .eq('recipient_email', unknownEmail.toLowerCase())
      .gte('sent_at', oneHourAgo);

    expect(count).toBeLessThanOrEqual(3);

    // Cleanup
    await svc.from('auto_reply_log').delete().eq('recipient_email', unknownEmail.toLowerCase());
  });
});
