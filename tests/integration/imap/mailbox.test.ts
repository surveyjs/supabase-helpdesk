// Opt-in end-to-end check of the IMAP adapter against a real server (GreenMail).
//   docker compose -f tests/integration/imap/docker-compose.yml up -d
//   IMAP_IT=1 npx vitest run tests/integration/imap      (PowerShell: $env:IMAP_IT='1')
//   docker compose -f tests/integration/imap/docker-compose.yml down
// The test expects a fresh container: restart it (`docker compose ... restart`) before a re-run.
// Without IMAP_IT=1 the suite is skipped, so the normal run needs no Docker.
import { vi, describe, it, expect, afterAll } from 'vitest';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';

// Default deps pull in server-only modules; the test injects every dependency.
vi.mock('@/lib/actions/inbound-email', () => ({ processInboundEmail: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServiceRoleClient: vi.fn() }));

import type { InboundEmailPayload } from '@/lib/actions/inbound-email';
import { connectImap, toServerPath } from '@/lib/email/inbound/imap-client';
import { runMailboxCheck } from '@/lib/email/inbound/imap-fetch';
import { mailboxFingerprint, type IncomingMailSettings } from '@/lib/email/settings';
import { startInboundWatcher } from '@/lib/deploy/inbound-watcher.mjs';
import { memoryMailboxStore } from '../../helpers/memory-mailbox-store';

const HOST = '127.0.0.1', IMAP_PORT = 3143, SMTP_PORT = 3025;
const USER = 'support', PASSWORD = 'secret', ADDRESS = 'support@localhost.test';
const settings: IncomingMailSettings = {
  mode: 'imap',
  replyToAddress: '',
  imap: {
    host: HOST, port: IMAP_PORT, tls: false, username: USER,
    folder: 'INBOX', processedFolder: 'HelpDesk/Processed', skippedFolder: 'HelpDesk/Skipped',
    fetchMode: 'poll', pollSeconds: 60, authservId: '',
  },
};

const smtp = nodemailer.createTransport({ host: HOST, port: SMTP_PORT, secure: false, tls: { rejectUnauthorized: false } });
const deliver = (subject: string, headers: Record<string, string> = {}) =>
  smtp.sendMail({
    from: 'customer@example.com', to: ADDRESS, subject, text: `Body of ${subject}`,
    messageId: `<${subject.replace(/\W+/g, '-')}-${Date.now()}@example.com>`, headers,
  });

async function count(folder: string): Promise<number> {
  const c = new ImapFlow({ host: HOST, port: IMAP_PORT, secure: false, auth: { user: USER, pass: PASSWORD }, logger: false });
  c.on('error', () => {});
  await c.connect();
  try {
    // GreenMail's hierarchy delimiter is '.', the settings use '/'.
    const status = await c.status(toServerPath(folder, '.'), { messages: true });
    return (status && status.messages) || 0;
  } catch {
    return 0; // folder not created yet
  } finally {
    await c.logout().catch(() => {});
  }
}

async function waitFor(cond: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
}

describe.skipIf(process.env.IMAP_IT !== '1')('real IMAP server (GreenMail)', () => {
  afterAll(() => smtp.close());

  it('real server: baseline, deliver, process, move, IDLE push', async () => {
    const store = memoryMailboxStore();
    const processed: InboundEmailPayload[] = [];
    const deps = {
      settings: async () => settings,
      password: async () => PASSWORD,
      store,
      connect: connectImap,
      process: async (p: InboundEmailPayload) => { processed.push(p); return { success: true }; },
      ownAddresses: async () => [ADDRESS],
    };

    // 1. The admin's save stores the start choice (the run never does); empty INBOX: first check only baselines.
    await store.setStart(mailboxFingerprint(settings.imap), 'now', null);
    expect(await count('INBOX')).toBe(0);
    expect(await runMailboxCheck('manual', deps)).toEqual({
      status: 'ok', baselined: true, processed: 0, skipped: 0, failed: 0,
    });

    // 2. One normal mail and one auto-reply: one processed, one skipped, both filed away.
    await deliver('Printer is broken');
    await deliver('Out of office', { 'Auto-Submitted': 'auto-replied' });
    expect(await runMailboxCheck('manual', deps)).toEqual({
      status: 'ok', baselined: false, processed: 1, skipped: 1, failed: 0,
    });
    expect(processed.map((p) => p.subject)).toEqual(['Printer is broken']);
    expect(await count('INBOX')).toBe(0);
    expect(await count('HelpDesk/Processed')).toBe(1);
    expect(await count('HelpDesk/Skipped')).toBe(1);

    // 3. IDLE watcher: one push on connect, then new mail leads to one more push POST.
    const posts: string[] = [];
    const fetchImpl = async (input: unknown, init?: { method?: string }) => {
      const url = String(input);
      if (url.endsWith('/watch-config')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            active: true, fingerprint: mailboxFingerprint(settings.imap),
            host: HOST, port: IMAP_PORT, tls: false, username: USER, password: PASSWORD, folder: 'INBOX',
          }),
        };
      }
      if (init?.method === 'POST') posts.push(url);
      return { ok: true, status: 200, json: async () => ({}) };
    };
    const logs: string[] = [];
    const watcher = startInboundWatcher({
      baseUrl: 'http://app.test', secret: 'test-secret', fetchImpl: fetchImpl as unknown as typeof fetch, log: (m: string) => logs.push(m),
    });
    try {
      await waitFor(() => logs.some((l) => l.includes('connected')), 5000);
      expect(logs.join('\n')).toContain('connected, waiting for mail');
      await waitFor(() => posts.length > 0, 2000);
      expect(posts).toEqual(['http://app.test/api/cron/inbound-email?trigger=push']); // the push on connect
      await new Promise((r) => setTimeout(r, 2000)); // let the connection enter IDLE
      await deliver('Pushed mail');
      await waitFor(() => posts.length > 1, 5000);
      expect(posts).toEqual([
        'http://app.test/api/cron/inbound-email?trigger=push', 'http://app.test/api/cron/inbound-email?trigger=push',
      ]);
    } finally {
      await watcher.stop();
    }
  }, 60_000);
});
