// Email end-to-end checks against a running helpdesk, GreenMail and the local dev Supabase,
// one test per case. Not part of CI. Setup and run: tests/mail-preview/README.md.
import { test, expect, type Page } from '@playwright/test';
import { selectSurveyDropdown, waitForSidebarSurveyAutosave } from '../helpers/surveyjs';
import {
  ADMIN, AGENT, ALICE, APP_URL, BLOCKED, MARK, STRANGER, SUPPORT, SUPPORT2,
  deleteSuiteData, diffAgainst, fetchParsed, getTicket, inboxMark, listMail, mailboxState, makeQueueDue, must,
  postsOf, profileId, restore, schedulerLogs, sendMail, settingValues, sleep, snapshot, svc, ticketsWithTitle,
  tinyPng, todayUtc, triggerInbound, triggerNotifications, waitForMail,
  type MailItem, type Snapshot, type Ticket,
} from './helpers';
import {
  chooseMode, chooseStart, fillImap, incomingForm, login, openEmailPage, saveIncoming, saveIncomingOk, smtpForm, startChoice,
} from './ui';

test.describe.configure({ mode: 'serial' });

const RUN = `${MARK}-${Date.now().toString(36)}`;
const tok = (c: string) => `${RUN}-${c}`;
const mid = (c: string, n = 1) => `<${tok(c)}-${n}@mail-preview.test>`;

const IMAP = { host: 'greenmail', port: 3143, tls: false, username: SUPPORT, password: 'x', fetchMode: 'poll' as const, pollSeconds: 30 };

let snap: Snapshot | null = null;
let runStart = '';
const created: number[] = [];
const ids: Record<string, string> = {};
let autoReplySubjects: Record<string, string> = {};

/** B's ticket and D's notification: the D → E → F → I thread reuses them. */
let bTicket: Ticket | null = null;
let dNotification: MailItem | null = null;

/** Triggers a mailbox check until `find` returns something (a `busy` answer is normal). */
async function processUntil<T>(what: string, find: () => Promise<T | null | undefined | false>, timeout = 60_000): Promise<T> {
  let found: T | null | undefined | false = null;
  await expect.poll(async () => {
    await triggerInbound();
    found = await find();
    return !!found;
  }, { message: what, timeout, intervals: [2_000] }).toBe(true);
  return found as T;
}

/** The single ticket whose title is exactly `title` (created by mail), tracked for cleanup. */
async function ticketTitled(title: string): Promise<Ticket | null> {
  const t = (await ticketsWithTitle(title)).find((x) => x.title === title) ?? null;
  if (t && !created.includes(t.id)) created.push(t.id);
  return t;
}

const norm = (s: string) => s.replace(/\r\n/g, '\n').trim();

async function openTicketAsAdmin(page: Page, t: Ticket) {
  await login(page, ADMIN);
  await page.goto(`/tickets/${t.id}/${t.slug}`);
  await expect(page.getByTestId('ticket-sidebar')).toBeVisible({ timeout: 20_000 });
}

test.beforeAll(async ({ browser }) => {
  runStart = new Date().toISOString();
  snap = await snapshot();

  for (const email of [ADMIN, ALICE, AGENT, BLOCKED]) ids[email] = await profileId(email);
  const stranger = must('stranger profile', await svc().from('profiles').select('id').ilike('email', STRANGER));
  expect(stranger, `${STRANGER} must not be a registered user`).toHaveLength(0);
  // Auto-replies are limited to 3 per hour per address.
  const recent = must('auto_reply_log', await svc().from('auto_reply_log').select('recipient_email')
    .in('recipient_email', [STRANGER, BLOCKED]).gte('sent_at', new Date(Date.now() - 3_600_000).toISOString())) as { recipient_email: string }[];
  for (const who of [STRANGER, BLOCKED]) {
    expect(recent.filter((r) => r.recipient_email === who).length, `auto-replies to ${who} in the last hour (limit 3)`).toBeLessThan(3);
  }
  const templates = must('templates', await svc().from('notification_templates').select('event_type, subject')
    .in('event_type', ['auto_reply_unknown_sender', 'auto_reply_blocked_user'])) as { event_type: string; subject: string }[];
  autoReplySubjects = Object.fromEntries(templates.map((t) => [t.event_type, t.subject]));

  const context = await browser.newContext({ baseURL: APP_URL });
  const page = await context.newPage();
  try {
    await login(page, ADMIN);
    await openEmailPage(page);

    // --- Outgoing mail: GreenMail, no username, sender support@helpdesk.test (autosaved), then the test send.
    const smtp = smtpForm(page);
    const fields: [RegExp, string, 'textbox' | 'spinbutton'][] = [
      [/SMTP Host/, 'greenmail', 'textbox'], [/SMTP Port/, '3025', 'spinbutton'],
      [/^Username$/, '', 'textbox'], [/Sender Email/, SUPPORT, 'textbox'],
    ];
    for (const [name, value, role] of fields) {
      const f = smtp.getByRole(role, { name });
      await expect(f).toBeVisible({ timeout: 15_000 });
      await f.fill(value);
      await f.press('Tab');
    }
    await expect.poll(async () => {
      const c = must('email_config', await svc().from('email_config').select('smtp_host, smtp_port, smtp_username, sender_email').single());
      return c;
    }, { message: 'SMTP settings autosaved', timeout: 20_000 }).toEqual({ smtp_host: 'greenmail', smtp_port: 3025, smtp_username: '', sender_email: SUPPORT });
    await expect(smtp.getByText('Email configuration saved.')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Send Test Email' }).click();
    await expect(page.getByText('Test email sent successfully! Configuration verified.')).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (must('email_config', await svc().from('email_config').select('is_verified').single()) as { is_verified: boolean }).is_verified,
      { message: 'SMTP marked verified' }).toBe(true);

    // --- Incoming mail: IMAP on GreenMail, poll every 30 s, start with mail that arrives from now on.
    await chooseMode(page, 'imap');
    await fillImap(page, IMAP);
    if (await startChoice(page).isVisible()) await chooseStart(page, 'now');
    await saveIncomingOk(page);
    expect(await settingValues(['inbound_email_mode', 'imap_host', 'imap_port', 'imap_tls', 'imap_username', 'imap_fetch_mode', 'imap_poll_seconds']))
      .toEqual({ inbound_email_mode: 'imap', imap_host: 'greenmail', imap_port: '3143', imap_tls: 'false', imap_username: SUPPORT, imap_fetch_mode: 'poll', imap_poll_seconds: '30' });

    // The first check only stores the read position; mail sent before it would be ignored.
    await processUntil('mailbox baselined', async () => {
      const s = await mailboxState();
      return s.config_fingerprint !== null && s.uidvalidity !== null && s.next_uid !== null;
    });
  } finally {
    await context.close();
  }
});

test.afterAll(async () => {
  const problems: string[] = [];
  if (snap) {
    try { await restore(snap); } catch (e) { problems.push(`restore: ${(e as Error).message}`); }
  }
  let deleted: number[] = [];
  try { deleted = await deleteSuiteData(created, runStart || new Date().toISOString()); } catch (e) { problems.push(`cleanup: ${(e as Error).message}`); }
  if (snap) {
    try {
      const diff = await diffAgainst(snap);
      if (diff.length) problems.push(`not restored: ${diff.join(', ')}`);
    } catch (e) { problems.push(`verify: ${(e as Error).message}`); }
  }
  const left = await ticketsWithTitle(MARK).catch(() => []);
  if (left.length) problems.push(`suite tickets left: ${left.map((t) => t.id).join(', ')}`);
  console.log(`[mail-preview] cleanup: deleted tickets [${deleted.join(', ')}]; snapshot ${problems.length ? 'NOT ' : ''}restored`);
  if (problems.length) throw new Error(problems.join('\n'));
});

test('A: Admin › Email: test connection, bad host, password field, status line', async ({ page }) => {
  await login(page, ADMIN);
  await openEmailPage(page);
  const form = incomingForm(page);
  const result = page.getByTestId('mailbox-action-result');

  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(result).toHaveText(/^Connected\. \d+ messages in INBOX\./, { timeout: 30_000 });
  await expect(result).toHaveAttribute('role', 'status');

  // Typed, not saved: the test uses the form as typed.
  await fillImap(page, { host: 'nohost' });
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(result).toHaveAttribute('role', 'alert', { timeout: 60_000 });
  const error = (await result.textContent())?.trim() ?? '';
  expect(error.length, 'error text for host nohost').toBeGreaterThan(0);
  expect(error).not.toMatch(/^Connected/);
  test.info().annotations.push({ type: 'nohost error', description: error });
  expect((await settingValues(['imap_host'])).imap_host, 'nohost was not saved').toBe('greenmail');

  await page.reload();
  await expect(form.getByText('Webhook', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(form.getByRole('textbox', { name: 'IMAP server' })).toHaveValue('greenmail');
  await expect(form.getByLabel('Password')).toHaveValue('');
  await expect(form.getByLabel('Password')).toHaveAttribute('placeholder', '•••• (unchanged)');

  await page.getByRole('button', { name: 'Check now' }).click();
  await expect(result).toHaveText(/^(Checked: \d+ new, \d+ skipped, \d+ failed|A check is already running\.)$/, { timeout: 60_000 });
  await expect(page.getByTestId('mailbox-status')).toContainText(/Last check .+ · \d+ new · OK/, { timeout: 15_000 });
});

test('B: customer email opens a ticket', async () => {
  const t = tok('B');
  const subject = `${t} Alice opens a ticket`;
  const body = `Hello support, this is ${t}.\nThe printer is on fire.`;
  await sendMail({ from: ALICE, subject, text: body, messageId: mid('B') });

  const ticket = await processUntil('ticket for B', () => ticketTitled(subject));
  expect(ticket.creator_id).toBe(ids[ALICE]);
  const posts = await postsOf(ticket.id);
  expect(posts).toHaveLength(1);
  expect(posts[0].is_original).toBe(true);
  expect(posts[0].author_id).toBe(ids[ALICE]);
  expect(norm(posts[0].body)).toBe(norm(body));

  await expect.poll(async () => (await listMail(SUPPORT, 'HelpDesk/Processed')).some((m) => m.subject === subject),
    { message: 'mail filed in HelpDesk/Processed', timeout: 15_000 }).toBe(true);
  expect((await listMail(SUPPORT)).some((m) => m.subject === subject), 'mail left the INBOX').toBe(false);
  bTicket = ticket;
});

test('C: customer email with an attachment', async () => {
  const t = tok('C');
  const subject = `${t} screenshot attached`;
  const png = tinyPng();
  await sendMail({
    from: ALICE, subject, text: `See the attached screenshot (${t}).`, messageId: mid('C'),
    attachments: [{ filename: `shot-${t}.png`, content: png, contentType: 'image/png' }],
  });

  const ticket = await processUntil('ticket for C', () => ticketTitled(subject));
  const [post] = await postsOf(ticket.id);
  const atts = must('attachments', await svc().from('attachments').select('original_filename, mime_type, file_size, storage_path')
    .eq('post_id', post.id)) as { original_filename: string; mime_type: string; file_size: number; storage_path: string }[];
  expect(atts).toHaveLength(1);
  expect(atts[0]).toMatchObject({ original_filename: `shot-${t}.png`, mime_type: 'image/png', file_size: png.length });
  const file = await svc().storage.from('attachments').download(atts[0].storage_path);
  expect(file.error, 'stored file downloads').toBeNull();
  expect(Buffer.from(await file.data!.arrayBuffer()).equals(png), 'stored bytes equal the attachment').toBe(true);
  expect(post.body).not.toContain('were not included');
});

test('D: admin reply notifies by email; customer reply by email threads with quote stripped', async ({ page }) => {
  test.skip(!bTicket, 'needs the ticket from B');
  const b = bTicket!;
  const t = tok('D');
  const adminText = `Admin answer ${t}: please try turning it off and on again.`;

  const mark = await inboxMark(ALICE);
  await openTicketAsAdmin(page, b);
  await page.getByTestId('main-reply-btn').click();
  const panel = page.getByTestId('main-reply-panel');
  await panel.locator('[data-testid="markdown-editor"] textarea[name="textarea"]').fill(adminText);
  await panel.getByRole('button', { name: 'Add a reply' }).click();
  await expect.poll(async () => (await postsOf(b.id)).some((p) => p.author_id === ids[ADMIN] && p.body.includes(adminText)),
    { message: 'admin reply stored', timeout: 20_000 }).toBe(true);

  // Agent replies are coalesced (notification_coalescing_delay_minutes); make the entry due, run the queue.
  const notification = await waitForMail(ALICE, mark, (m) => m.subject.includes(`[Ticket #${b.id}]`), {
    timeoutMs: 90_000,
    tick: async () => { await makeQueueDue(b.id); await triggerNotifications(); },
  });
  expect(notification.replyTo, 'Reply-To of the notification').toEqual([SUPPORT]);
  expect(notification.messageId).toMatch(new RegExp(`^<ticket-${b.id}\\.[0-9a-f]{16}@helpdesk\\.test>$`));
  dNotification = notification;

  const parsed = await fetchParsed(ALICE, notification.uid);
  const quoted = norm(parsed.text ?? '').split('\n').map((l) => `> ${l}`).join('\n');
  const replyText = `Thanks, that is Alice answering ${t}.`;
  const before = (await ticketsWithTitle(MARK)).length;
  await sendMail({
    from: ALICE, subject: `Re: ${notification.subject}`, messageId: mid('D'),
    inReplyTo: notification.messageId, references: [notification.messageId],
    text: `${replyText}\n\n> quoted-${t}\n${quoted}\n`,
  });

  const post = await processUntil('reply post on B', async () =>
    (await postsOf(b.id)).find((p) => p.author_id === ids[ALICE] && p.body.includes(replyText)));
  expect(norm(post.body), 'quoted text stripped').toBe(replyText);
  expect((await ticketsWithTitle(MARK)).length, 'no new ticket').toBe(before);
});

test('E: reply without [Ticket #] in the subject threads by In-Reply-To/References', async () => {
  test.skip(!bTicket || !dNotification, 'needs the ticket from B and the notification from D');
  const b = bTicket!;
  const n = dNotification!;
  const t = tok('E');
  const subject = `Re: ${n.subject.replace(`[Ticket #${b.id}]`, '').replace(/\s+/g, ' ').trim()}`;
  expect(subject).not.toContain('[Ticket #');
  const text = `Alice again, header-only threading ${t}.`;
  const before = (await ticketsWithTitle(MARK)).length;
  await sendMail({ from: ALICE, subject, text, messageId: mid('E'), inReplyTo: n.messageId, references: [n.messageId] });

  const post = await processUntil('header-threaded post on B', async () =>
    (await postsOf(b.id)).find((p) => p.author_id === ids[ALICE] && p.body.includes(text)));
  expect(norm(post.body)).toBe(text);
  expect((await ticketsWithTitle(MARK)).length, 'no new ticket').toBe(before);
});

test('F: email reply re-opens a closed ticket', async ({ page }) => {
  test.skip(!bTicket || !dNotification, 'needs the ticket from B and the notification from D');
  const b = bTicket!;
  const n = dNotification!;
  const t = tok('F');

  await openTicketAsAdmin(page, b);
  const survey = page.getByTestId('ticket-sidebar').getByTestId('ticket-sidebar-survey');
  await expect(survey).toBeVisible({ timeout: 15_000 });
  await selectSurveyDropdown(survey, 'status', 'Closed');
  await waitForSidebarSurveyAutosave(page);
  await expect.poll(async () => (await getTicket(b.id)).status, { message: 'ticket closed', timeout: 15_000 }).toBe('closed');

  const text = `Alice: it broke again ${t}.`;
  await sendMail({ from: ALICE, subject: `Re: ${n.subject}`, text, messageId: mid('F'), inReplyTo: n.messageId, references: [n.messageId] });
  await processUntil('reply post after close', async () =>
    (await postsOf(b.id)).find((p) => p.author_id === ids[ALICE] && p.body.includes(text)));
  expect((await getTicket(b.id)).status, 'status after the email reply').toBe('open');
});

test('G: unknown sender gets an auto-reply and no ticket', async () => {
  const t = tok('G');
  const subject = `${t} hello from a stranger`;
  const mark = await inboxMark(STRANGER);
  await sendMail({ from: STRANGER, subject, text: `Who am I? ${t}`, messageId: mid('G') });

  const reply = await processUntil('auto-reply to the stranger', async () =>
    (await listMail(STRANGER)).find((m) => m.uid > mark && m.subject === autoReplySubjects.auto_reply_unknown_sender));
  expect(reply.from).toBe(SUPPORT);
  expect(await ticketsWithTitle(t), 'no ticket').toHaveLength(0);
  await expect.poll(async () => (await listMail(SUPPORT, 'HelpDesk/Processed')).some((m) => m.subject === subject),
    { message: 'mail filed as processed', timeout: 15_000 }).toBe(true);
});

test('H: blocked user gets an auto-reply and no ticket', async () => {
  const t = tok('H');
  const subject = `${t} blocked user writes`;
  const mark = await inboxMark(BLOCKED);
  const startedAt = new Date().toISOString();
  await sendMail({ from: BLOCKED, subject, text: `Let me in ${t}`, messageId: mid('H') });

  const reply = await processUntil('auto-reply to the blocked user', async () =>
    (await listMail(BLOCKED)).find((m) => m.uid > mark && m.subject === autoReplySubjects.auto_reply_blocked_user));
  expect(reply.from).toBe(SUPPORT);
  expect(await ticketsWithTitle(t), 'no ticket').toHaveLength(0);
  const byBlocked = must('tickets by blocked', await svc().from('tickets').select('id').eq('creator_id', ids[BLOCKED]).gte('created_at', startedAt));
  expect(byBlocked, 'no ticket by the blocked user').toHaveLength(0);
  const logged = must('auto_reply_log', await svc().from('auto_reply_log').select('reply_type')
    .eq('recipient_email', BLOCKED).gte('sent_at', startedAt)) as { reply_type: string }[];
  expect(logged.map((r) => r.reply_type)).toEqual(['blocked_user']);
});

test('I: agent email on a customer thread opens own ticket; agent reply posts there', async () => {
  test.skip(!bTicket || !dNotification, 'needs the ticket from B and the notification from D');
  const b = bTicket!;
  const n = dNotification!;
  const t = tok('I');
  const subject = `Re: ${n.subject} (${t})`;
  expect(subject).toContain(`[Ticket #${b.id}]`);
  const text = `Agent Smith answering by mail ${t}.`;
  await sendMail({ from: AGENT, subject, text, messageId: mid('I', 1), inReplyTo: n.messageId, references: [n.messageId] });

  const own = await processUntil('ticket opened by the agent', () => ticketTitled(subject));
  expect(own.creator_id).toBe(ids[AGENT]);
  expect((await postsOf(b.id)).filter((p) => p.author_id === ids[AGENT]), 'no agent post on Alice\'s ticket').toHaveLength(0);
  const [original] = await postsOf(own.id);
  expect(norm(original.body)).toBe(text);

  const followUp = `Agent follow-up on my own ticket ${t}.`;
  await sendMail({ from: AGENT, subject: `Re: [Ticket #${own.id}] agent follow-up ${t}`, text: followUp, messageId: mid('I', 2) });
  await processUntil('agent reply on own ticket', async () =>
    (await postsOf(own.id)).find((p) => p.author_id === ids[AGENT] && !p.is_original && p.body.includes(followUp)));
  expect(await ticketsWithTitle(`agent follow-up ${t}`), 'follow-up did not open a ticket').toHaveLength(0);
  expect((await postsOf(b.id)).filter((p) => p.author_id === ids[AGENT])).toHaveLength(0);
});

test('J: Off keeps mail in the mailbox; IMAP again with same settings reads it without a start question', async ({ page }) => {
  const t = tok('J');
  const subject = `${t} sent while incoming mail is off`;
  await login(page, ADMIN);
  await openEmailPage(page);
  await chooseMode(page, 'off');
  await saveIncomingOk(page);
  expect((await settingValues(['inbound_email_mode'])).inbound_email_mode).toBe('off');

  await sendMail({ from: ALICE, subject, text: `Off mode ${t}`, messageId: mid('J') });
  await expect.poll(async () => (await listMail(SUPPORT)).some((m) => m.subject === subject),
    { message: 'mail delivered to the INBOX', timeout: 15_000 }).toBe(true);
  expect(await triggerInbound()).toEqual({ status: 'skipped', reason: 'off' });
  await sleep(12_000); // one scheduler tick as well
  expect(await ticketsWithTitle(t), 'no ticket while Off').toHaveLength(0);
  expect((await listMail(SUPPORT)).some((m) => m.subject === subject), 'mail still in the INBOX').toBe(true);

  await page.reload();
  await expect(incomingForm(page).getByText('Webhook', { exact: true })).toBeVisible({ timeout: 20_000 });
  await chooseMode(page, 'imap');
  await expect(incomingForm(page).getByRole('textbox', { name: 'IMAP server' })).toHaveValue('greenmail');
  await expect(incomingForm(page).getByRole('textbox', { name: 'Username' })).toHaveValue(SUPPORT);
  await expect(startChoice(page), 'no start question for the same mailbox').toBeHidden();
  await saveIncomingOk(page);
  expect((await settingValues(['inbound_email_mode'])).inbound_email_mode).toBe('imap');

  const ticket = await processUntil('ticket for J after IMAP is back', () => ticketTitled(subject));
  expect(ticket.creator_id).toBe(ids[ALICE]);
});

test('K: instant mode creates the ticket within about 20 s without a manual check', async ({ page }) => {
  const t = tok('K');
  const subject = `${t} instant delivery`;
  await login(page, ADMIN);
  await openEmailPage(page);
  await fillImap(page, { fetchMode: 'idle' });
  const switchedAt = new Date(Date.now() - 2_000).toISOString();
  await saveIncomingOk(page);
  expect((await settingValues(['imap_fetch_mode'])).imap_fetch_mode).toBe('idle');
  try {
    // The scheduler's watcher reads its config every 60 s; wait until it holds the IDLE connection.
    await expect.poll(() => /\[inbound-watcher\] connected, waiting for mail/.test(schedulerLogs(switchedAt)),
      { message: 'IDLE watcher connected (scheduler log)', timeout: 100_000, intervals: [3_000] }).toBe(true);
    // Its connect push runs a check, so the 5-minute safety poll is not due during the 20 s window.
    await expect.poll(async () => {
      const at = (await mailboxState()).last_check_at as string | null;
      return !!at && Date.parse(at) >= Date.parse(switchedAt);
    }, { message: 'check after the watcher connected', timeout: 30_000, intervals: [2_000] }).toBe(true);

    const sentAt = Date.now();
    await sendMail({ from: ALICE, subject, text: `Instant mode ${t}`, messageId: mid('K') });
    await expect.poll(async () => !!(await ticketTitled(subject)),
      { message: 'ticket via the push path (no manual trigger)', timeout: 20_000, intervals: [1_000] }).toBe(true);
    test.info().annotations.push({ type: 'push latency', description: `${((Date.now() - sentAt) / 1000).toFixed(1)} s` });
  } finally {
    await openEmailPage(page);
    await fillImap(page, { fetchMode: 'poll', pollSeconds: 30 });
    await saveIncomingOk(page);
    expect((await settingValues(['imap_fetch_mode'])).imap_fetch_mode).toBe('poll');
  }
});

test('L: new mailbox with "since" reads earlier mail; back to the old one from now on', async ({ page }) => {
  const t = tok('L');
  const subjects = [`${t} first waiting mail`, `${t} second waiting mail`];
  await sendMail({ from: ALICE, to: SUPPORT2, subject: subjects[0], text: `First ${t}`, messageId: mid('L', 1) });
  await sendMail({ from: ALICE, to: SUPPORT2, subject: subjects[1], text: `Second ${t}`, messageId: mid('L', 2) });
  await expect.poll(async () => (await listMail(SUPPORT2)).filter((m) => subjects.includes(m.subject)).length,
    { message: 'both mails in support2', timeout: 15_000 }).toBe(2);

  await login(page, ADMIN);
  await openEmailPage(page);
  await fillImap(page, { username: SUPPORT2 });
  await expect(startChoice(page), 'start question for a new mailbox').toBeVisible();
  const since = todayUtc();
  await chooseStart(page, 'since', since);
  await saveIncomingOk(page);
  expect((await settingValues(['imap_username'])).imap_username).toBe(SUPPORT2);
  const s = await mailboxState();
  expect({ mode: s.start_mode, since: s.start_since }).toEqual({ mode: 'since', since });

  await processUntil('both support2 mails became tickets', async () => {
    const a = await ticketTitled(subjects[0]);
    const b = await ticketTitled(subjects[1]);
    return a && b;
  });

  await openEmailPage(page);
  await fillImap(page, { username: SUPPORT });
  await expect(startChoice(page)).toBeVisible();
  await chooseStart(page, 'now');
  await saveIncomingOk(page);
  expect((await settingValues(['imap_username'])).imap_username).toBe(SUPPORT);
  expect((await mailboxState()).start_mode).toBe('now');
  await processUntil('support mailbox baselined again', async () => {
    const st = await mailboxState();
    return st.uidvalidity !== null && st.next_uid !== null;
  });
});

test('M: webhook mode shows the URL and Bearer text, requires Reply-To, and stops mailbox checks', async ({ page }) => {
  await login(page, ADMIN);
  await openEmailPage(page);
  const form = incomingForm(page);
  await chooseMode(page, 'webhook');
  await expect(form.getByText(`POST ${APP_URL}/api/inbound-email`)).toBeVisible();
  await expect(form.getByText('Authorization: Bearer <INBOUND_EMAIL_WEBHOOK_SECRET>')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Test connection' })).toBeHidden();

  const replyTo = form.getByRole('textbox', { name: /Reply-To address/ });
  await replyTo.fill('');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(replyTo, 'Reply-To marked invalid').toHaveAttribute('aria-invalid', 'true');
  await expect(form.locator('.sd-question__erbox, [role="alert"]').first()).toBeVisible();
  expect((await settingValues(['inbound_email_mode'])).inbound_email_mode, 'not saved').toBe('imap');

  await replyTo.fill(SUPPORT);
  const text = await saveIncoming(page);
  expect(text).toBe('Incoming mail settings saved.');
  expect(await settingValues(['inbound_email_mode', 'inbound_email_reply_to_address']))
    .toEqual({ inbound_email_mode: 'webhook', inbound_email_reply_to_address: SUPPORT });

  try {
    await sleep(3_000); // a check that started before the save may still record
    const before = (await mailboxState()).last_check_at;
    expect(await triggerInbound()).toEqual({ status: 'skipped', reason: 'off' });
    await sleep(25_000);
    expect((await mailboxState()).last_check_at, 'no mailbox check in webhook mode').toBe(before);
  } finally {
    await openEmailPage(page);
    await chooseMode(page, 'imap');
    await form.getByRole('textbox', { name: /Reply-To address/ }).fill('');
    await expect(startChoice(page), 'same mailbox: no start question').toBeHidden();
    await saveIncomingOk(page);
    expect(await settingValues(['inbound_email_mode', 'inbound_email_reply_to_address']))
      .toEqual({ inbound_email_mode: 'imap', inbound_email_reply_to_address: '' });
  }
});
