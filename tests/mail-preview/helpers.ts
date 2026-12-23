// Helpers for the mail-preview suite: database snapshot/restore, mail over GreenMail's SMTP
// and IMAP host ports, and cron triggers. Settings live in env.ts.
import { spawnSync } from 'node:child_process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { APP_URL, IMAP_PORT, SCHEDULER_CONTAINER, SMTP_PORT, SUPABASE_URL, secret } from './env';
import { simpleParser, type ParsedMail } from 'mailparser';

// ---------------------------------------------------------------- environment

export { APP_URL, SUPABASE_URL, SCHEDULER_CONTAINER } from './env';

export const SUPPORT = 'support@helpdesk.test';
export const SUPPORT2 = 'support2@helpdesk.test';
export const ALICE = 'alice@example.com';
export const ADMIN = 'admin@example.com';
export const AGENT = 'agent.smith@example.com';
export const BLOCKED = 'blocked@test.com';
export const STRANGER = 'stranger@nowhere.test';
/** Every ticket title, Message-ID and subject of the suite carries this, so a crashed run is still cleaned up. */
export const MARK = 'MAILPREV';

let _svc: SupabaseClient | null = null;
export function svc(): SupabaseClient {
  _svc ??= createClient(SUPABASE_URL, secret('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return _svc;
}

/** Throws on a supabase-js error; returns the data otherwise. */
export function must<T>(what: string, r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
}

// ---------------------------------------------------------------- snapshot / restore

type Row = Record<string, unknown>;
export type Snapshot = {
  settings: { key: string; value: string }[];
  emailConfig: Row;
  state: Row;
  failures: Row[];
  imapPassword: string | null;
  smtpPassword: string | null;
  queue: Row[];
};

async function readSecret(name: 'imap_password' | 'smtp_password'): Promise<string | null> {
  const data = must(`read ${name}`, await svc().rpc('get_oauth_secret', { secret_name: name }));
  return typeof data === 'string' && data !== '' ? data : null;
}

async function writeSecret(name: 'imap_password' | 'smtp_password', value: string | null) {
  const r = value === null
    ? await svc().rpc('delete_oauth_secret', { secret_name: name })
    : await svc().rpc('store_oauth_secret', {
      secret_name: name, secret_value: value,
      secret_description: name === 'imap_password' ? 'IMAP mailbox password' : 'SMTP password',
    });
  must(`write ${name}`, r);
}

export async function snapshot(): Promise<Snapshot> {
  const s = svc();
  const allSettings = must('read app_settings', await s.from('app_settings').select('key, value')) as { key: string; value: string }[];
  const settings = allSettings.filter((r) => r.key.startsWith('inbound_email') || r.key.startsWith('imap_'));
  const configs = must('read email_config', await s.from('email_config').select('*')) as Row[];
  if (configs.length !== 1) throw new Error(`expected one email_config row, found ${configs.length}`);
  const state = must('read inbound_mailbox_state', await s.from('inbound_mailbox_state').select('*').eq('id', 1).single()) as Row;
  const failures = must('read inbound_mailbox_failures', await s.from('inbound_mailbox_failures').select('*')) as Row[];
  // Configuring SMTP lets the notification cron send (and delete) queue entries that waited
  // for a verified SMTP config; they are put back afterwards.
  const queue = must('read notification_coalescing_queue', await s.from('notification_coalescing_queue').select('*')) as Row[];
  return {
    settings, emailConfig: configs[0], state, failures, queue,
    imapPassword: await readSecret('imap_password'),
    smtpPassword: await readSecret('smtp_password'),
  };
}

export async function restore(snap: Snapshot) {
  const s = svc();
  // Settings first: with the old mode back the scheduler stops reading the mailbox.
  for (const { key, value } of snap.settings) {
    const rows = must(`restore app_settings.${key}`, await s.from('app_settings').update({ value }).eq('key', key).select('key'));
    if (!rows || rows.length !== 1) throw new Error(`app_settings.${key} not found on restore`);
  }
  await new Promise((r) => setTimeout(r, 3000)); // let a check that is still running finish
  const { id: stateId, ...state } = snap.state;
  must('restore inbound_mailbox_state', await s.from('inbound_mailbox_state').update(state).eq('id', stateId as number));
  must('clear inbound_mailbox_failures', await s.from('inbound_mailbox_failures').delete().not('uid', 'is', null));
  if (snap.failures.length) must('restore inbound_mailbox_failures', await s.from('inbound_mailbox_failures').insert(snap.failures));
  const { id: configId, ...config } = snap.emailConfig;
  must('restore email_config', await s.from('email_config').update(config).eq('id', configId as string));
  await writeSecret('imap_password', snap.imapPassword);
  await writeSecret('smtp_password', snap.smtpPassword);
  if (snap.queue.length) {
    must('restore notification_coalescing_queue', await s.from('notification_coalescing_queue').upsert(snap.queue));
  }
}

/** Compares the live state with the snapshot; returns the differences (empty = restored). */
export async function diffAgainst(snap: Snapshot): Promise<string[]> {
  const now = await snapshot();
  const out: string[] = [];
  const j = (v: unknown) => JSON.stringify(v, Object.keys((v ?? {}) as object).sort());
  const byKey = (a: { key: string }[]) => [...a].sort((x, y) => x.key.localeCompare(y.key));
  if (JSON.stringify(byKey(now.settings)) !== JSON.stringify(byKey(snap.settings))) out.push('app_settings');
  if (j(now.emailConfig) !== j(snap.emailConfig)) out.push('email_config');
  const { lease_owner: _a, lease_until: _b, ...stateNow } = now.state;
  const { lease_owner: _c, lease_until: _d, ...stateWas } = snap.state;
  if (j(stateNow) !== j(stateWas)) out.push('inbound_mailbox_state');
  if (now.failures.length !== snap.failures.length) out.push('inbound_mailbox_failures');
  if (now.imapPassword !== snap.imapPassword) out.push('vault imap_password');
  if (now.smtpPassword !== snap.smtpPassword) out.push('vault smtp_password');
  const ids = (q: Row[]) => q.map((r) => String(r.id)).sort().join(',');
  if (ids(now.queue) !== ids(snap.queue)) out.push('notification_coalescing_queue');
  return out;
}

// ---------------------------------------------------------------- suite data cleanup

/** Deletes every ticket whose title carries MARK (with its attachment files), the claimed Message-IDs and the run's auto-reply log rows. */
export async function deleteSuiteData(extraTicketIds: number[], runStartIso: string): Promise<number[]> {
  const s = svc();
  const byTitle = must('find suite tickets', await s.from('tickets').select('id').ilike('title', `%${MARK}%`)) as { id: number }[];
  const ids = [...new Set([...extraTicketIds, ...byTitle.map((t) => t.id)])];
  if (ids.length) {
    const posts = must('find suite posts', await s.from('posts').select('id').in('ticket_id', ids)) as { id: string }[];
    if (posts.length) {
      const atts = must('find suite attachments', await s.from('attachments').select('storage_path')
        .in('post_id', posts.map((p) => p.id))) as { storage_path: string | null }[];
      const paths = atts.map((a) => a.storage_path).filter((p): p is string => !!p);
      if (paths.length) {
        const r = await s.storage.from('attachments').remove(paths);
        if (r.error) throw new Error(`remove attachment files: ${r.error.message}`);
      }
    }
    must('delete suite tickets', await s.from('tickets').delete().in('id', ids));
  }
  must('delete suite Message-IDs', await s.from('inbound_email_messages').delete().ilike('message_id', `%${MARK}%`));
  must('delete suite auto-reply log rows', await s.from('auto_reply_log').delete()
    .in('recipient_email', [STRANGER, BLOCKED]).gte('sent_at', runStartIso));
  return ids;
}

// ---------------------------------------------------------------- tickets

export type Ticket = { id: number; title: string; slug: string; status: string; creator_id: string; created_at: string };

export async function profileId(email: string): Promise<string> {
  const p = must(`profile ${email}`, await svc().from('profiles').select('id').ilike('email', email).single()) as { id: string };
  return p.id;
}

export async function ticketsWithTitle(fragment: string): Promise<Ticket[]> {
  return must('read tickets', await svc().from('tickets').select('id, title, slug, status, creator_id, created_at')
    .ilike('title', `%${fragment}%`).order('id')) as Ticket[];
}

export async function getTicket(id: number): Promise<Ticket> {
  return must(`read ticket ${id}`, await svc().from('tickets').select('id, title, slug, status, creator_id, created_at')
    .eq('id', id).single()) as Ticket;
}

export type Post = { id: string; author_id: string; body: string; is_original: boolean; created_at: string };
export async function postsOf(ticketId: number): Promise<Post[]> {
  return must(`read posts of ${ticketId}`, await svc().from('posts').select('id, author_id, body, is_original, created_at')
    .eq('ticket_id', ticketId).order('created_at')) as Post[];
}

export async function mailboxState(): Promise<Record<string, unknown>> {
  return must('read mailbox state', await svc().from('inbound_mailbox_state').select('*').eq('id', 1).single()) as Record<string, unknown>;
}

export async function settingValues(keys: string[]): Promise<Record<string, string>> {
  const rows = must('read settings', await svc().from('app_settings').select('key, value').in('key', keys)) as { key: string; value: string }[];
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

// ---------------------------------------------------------------- cron triggers

const cronHeaders = () => ({ Authorization: `Bearer ${secret('CRON_SECRET')}` });

/** One manual mailbox check; resolves to the CheckResult ({ status, ... }). */
export async function triggerInbound(): Promise<{ status: string; reason?: string; error?: string; processed?: number }> {
  const res = await fetch(`${APP_URL}/api/cron/inbound-email?trigger=manual`, { method: 'POST', headers: cronHeaders() });
  if (res.status !== 200) throw new Error(`inbound-email cron -> HTTP ${res.status}`);
  return res.json();
}

/** Runs the notification queue once (the scheduler does this every 60 s). */
export async function triggerNotifications(): Promise<void> {
  const res = await fetch(`${APP_URL}/api/cron/notifications`, { method: 'POST', headers: cronHeaders() });
  if (res.status !== 200) throw new Error(`notifications cron -> HTTP ${res.status}`);
}

/**
 * Makes the coalesced notifications of `ticketId` due now. Agent actions are coalesced for
 * notification_coalescing_delay_minutes (3 here); this skips that wait, nothing else.
 */
export async function makeQueueDue(ticketId: number): Promise<void> {
  must('fast-forward the notification queue', await svc().from('notification_coalescing_queue')
    .update({ send_after: new Date(Date.now() - 1000).toISOString() }).eq('ticket_id', ticketId));
}

/** Scheduler container log lines since `sinceIso` (docker logs; read-only). */
export function schedulerLogs(sinceIso: string): string {
  const r = spawnSync('docker', ['logs', '--since', sinceIso, SCHEDULER_CONTAINER], { encoding: 'utf8' });
  if (r.error) throw r.error;
  return `${r.stdout ?? ''}${r.stderr ?? ''}`;
}

// ---------------------------------------------------------------- mail

const smtp = nodemailer.createTransport({ host: '127.0.0.1', port: SMTP_PORT, secure: false, ignoreTLS: true });

export type OutMail = {
  from: string; to?: string; subject: string; text: string; messageId: string;
  inReplyTo?: string; references?: string[];
  attachments?: { filename: string; content: Buffer; contentType: string }[];
};

export async function sendMail(m: OutMail): Promise<void> {
  await smtp.sendMail({
    from: m.from, to: m.to ?? SUPPORT, subject: m.subject, text: m.text, messageId: m.messageId,
    inReplyTo: m.inReplyTo, references: m.references, attachments: m.attachments,
  });
}

async function withImap<T>(user: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = new ImapFlow({
    host: '127.0.0.1', port: IMAP_PORT, secure: false, doSTARTTLS: false,
    auth: { user, pass: 'x' }, logger: false,
  });
  c.on('error', () => {});
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.logout().catch(() => c.close());
  }
}

/** Server path of a '/'-separated folder, or null when it does not exist. */
async function folderPath(c: ImapFlow, folder: string): Promise<string | null> {
  if (folder === 'INBOX') return 'INBOX';
  const boxes = await c.list();
  const want = folder.split('/');
  const hit = boxes.find((b) => {
    const parts = b.delimiter ? b.path.split(b.delimiter) : [b.path];
    return parts.length === want.length && parts.every((p, i) => p === want[i]);
  });
  return hit?.path ?? null;
}

export type MailItem = {
  uid: number; subject: string; messageId: string; from: string; replyTo: string[];
  inReplyTo: string; date: Date | null;
};

/** Messages in `folder` of `user`'s mailbox (empty when the folder does not exist). */
export async function listMail(user: string, folder = 'INBOX'): Promise<MailItem[]> {
  return withImap(user, async (c) => {
    const path = await folderPath(c, folder);
    if (!path) return [];
    const lock = await c.getMailboxLock(path);
    try {
      const out: MailItem[] = [];
      if ((c.mailbox && typeof c.mailbox === 'object' && c.mailbox.exists === 0)) return out;
      for await (const m of c.fetch('1:*', { uid: true, envelope: true })) {
        const e = m.envelope;
        out.push({
          uid: m.uid,
          subject: e?.subject ?? '',
          messageId: e?.messageId ?? '',
          from: e?.from?.[0]?.address ?? '',
          replyTo: (e?.replyTo ?? []).map((a) => a.address ?? ''),
          inReplyTo: e?.inReplyTo ?? '',
          date: e?.date ? new Date(e.date) : null,
        });
      }
      return out;
    } finally {
      lock.release();
    }
  });
}

/** Highest UID in the INBOX now; mail that arrives later has a higher one. */
export async function inboxMark(user: string): Promise<number> {
  const all = await listMail(user);
  return all.reduce((m, x) => Math.max(m, x.uid), 0);
}

export async function fetchParsed(user: string, uid: number, folder = 'INBOX'): Promise<ParsedMail> {
  return withImap(user, async (c) => {
    const path = await folderPath(c, folder);
    if (!path) throw new Error(`no folder ${folder} for ${user}`);
    const lock = await c.getMailboxLock(path);
    try {
      const m = await c.fetchOne(String(uid), { source: true }, { uid: true });
      if (!m || !m.source) throw new Error(`message ${uid} not found in ${user}/${folder}`);
      return simpleParser(m.source);
    } finally {
      lock.release();
    }
  });
}

/**
 * Polls `user`'s INBOX until a message above `afterUid` matches; `tick` runs before each look
 * (e.g. to run the notification queue). Throws with what did arrive when the time is up.
 */
export async function waitForMail(
  user: string, afterUid: number, match: (m: MailItem) => boolean,
  { timeoutMs = 90_000, tick }: { timeoutMs?: number; tick?: () => Promise<void> } = {},
): Promise<MailItem> {
  const deadline = Date.now() + timeoutMs;
  let seen: MailItem[] = [];
  for (;;) {
    if (tick) await tick();
    seen = (await listMail(user)).filter((m) => m.uid > afterUid);
    const hit = seen.find(match);
    if (hit) return hit;
    if (Date.now() > deadline) {
      throw new Error(`no matching mail for ${user} within ${timeoutMs / 1000}s; new subjects: ${JSON.stringify(seen.map((m) => m.subject))}`);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

/** A tiny valid PNG (1×1, red). */
export function tinyPng(): Buffer {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
    'base64',
  );
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Today's date in UTC as YYYY-MM-DD (the app reads a start date as T00:00:00Z). */
export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}
