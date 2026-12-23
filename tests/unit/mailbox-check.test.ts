import { vi, describe, it, expect } from 'vitest';
import { simpleParser } from 'mailparser';

// Default deps pull in server-only modules; the tests inject every dependency.
vi.mock('@/lib/actions/inbound-email', () => ({ processInboundEmail: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServiceRoleClient: vi.fn() }));

import type { InboundEmailPayload } from '@/lib/actions/inbound-email';
import type { MailboxClient } from '@/lib/email/inbound/imap-client';
import { mailboxFingerprint, type IncomingMailSettings } from '@/lib/email/settings';
import { runMailboxCheck, type MailboxDeps, RUN_BUDGET_MS } from '@/lib/email/inbound/imap-fetch';
import type { MailboxState } from '@/lib/email/inbound/mailbox-state';
import { memoryMailboxStore } from '../helpers/memory-mailbox-store';
import { fakeSupabase } from '../helpers/fake-supabase';
import { createServiceRoleClient } from '@/lib/supabase/server';

const PROCESSED = 'HelpDesk/Processed';
const SKIPPED = 'HelpDesk/Skipped';
const T0 = new Date('2026-12-23T10:00:00Z');

function imapSettings(over: Partial<IncomingMailSettings['imap']> = {}, mode: IncomingMailSettings['mode'] = 'imap'): IncomingMailSettings {
  return {
    mode,
    replyToAddress: '',
    imap: {
      host: 'imap.example.com', port: 993, tls: true, username: 'help@example.com',
      folder: 'INBOX', processedFolder: PROCESSED, skippedFolder: SKIPPED,
      fetchMode: 'poll', pollSeconds: 60, authservId: '', ...over,
    },
  };
}
const FP = mailboxFingerprint(imapSettings().imap);

function mail(n: number, opts: { headers?: string; noMessageId?: boolean; from?: string | null } = {}): string {
  const lines: string[] = [];
  if (opts.from !== null) lines.push(`From: ${opts.from ?? `customer${n}@example.org`}`);
  lines.push('To: help@example.com', `Subject: Question ${n}`);
  if (!opts.noMessageId) lines.push(`Message-ID: <m${n}@example.org>`);
  if (opts.headers) lines.push(opts.headers);
  lines.push('Content-Type: text/plain', '', `Body ${n}`, '');
  return lines.join('\r\n');
}

type FakeBox = {
  uidValidity: number;
  uidNext: number;
  messages: Map<number, { raw: string; date: Date }>;
  folders: Record<string, number[]>;
};

function fakeMailbox(init: Partial<FakeBox> = {}) {
  const box: FakeBox = { uidValidity: 1, uidNext: 1, messages: new Map(), folders: {}, ...init };
  const add = (uid: number, raw = mail(uid), date = T0) => {
    box.messages.set(uid, { raw, date });
    box.uidNext = Math.max(box.uidNext, uid + 1);
  };
  const client: MailboxClient = {
    open: vi.fn(async () => ({ uidValidity: box.uidValidity, uidNext: box.uidNext })),
    searchUids: vi.fn(async (q: { fromUid: number } | { since: Date }) => {
      const uids = [...box.messages.entries()]
        .filter(([uid, m]) => ('fromUid' in q ? uid >= q.fromUid : m.date.getTime() >= q.since.getTime()))
        .map(([uid]) => uid);
      return uids.sort((a, b) => a - b);
    }),
    existingUids: vi.fn(async (uids: number[]) => uids.filter((u) => box.messages.has(u)).sort((a, b) => a - b)),
    fetchSource: vi.fn(async (uid: number) => {
      const m = box.messages.get(uid);
      if (!m) throw new Error(`Message UID ${uid} not found`);
      return Buffer.from(m.raw);
    }),
    moveTo: vi.fn(async (uid: number, folder: string) => {
      if (!box.messages.delete(uid)) throw new Error(`Message UID ${uid} not found`);
      (box.folders[folder] ??= []).push(uid);
    }),
    close: vi.fn(async () => {}),
  };
  const inbox = () => [...box.messages.keys()].sort((a, b) => a - b);
  return { box, add, client, inbox };
}

function setup(opts: { state?: Partial<MailboxState>; box?: Partial<FakeBox>; settings?: IncomingMailSettings } = {}) {
  const mb = fakeMailbox(opts.box);
  const store = memoryMailboxStore({ fingerprint: FP, uidValidity: 1, nextUid: 1, ...opts.state });
  const ctx = {
    settings: opts.settings ?? imapSettings(),
    clock: T0,
  };
  const payloads: InboundEmailPayload[] = [];
  const process = vi.fn(async (p: InboundEmailPayload): Promise<{ success: boolean; error?: string }> => {
    payloads.push(p);
    return { success: true };
  });
  const deps: Partial<MailboxDeps> = {
    settings: vi.fn(async () => ctx.settings),
    password: async () => 'secret',
    store,
    connect: vi.fn(async () => mb.client),
    parse: (src: Buffer) => simpleParser(src),
    process,
    ownAddresses: async () => ['help@example.com', 'noreply@example.com'],
    now: () => ctx.clock,
    leaseOwner: 'test-run',
  };
  return { ...mb, store, ctx, payloads, process, deps };
}

describe('runMailboxCheck', () => {
  it('returns off when the mode is not imap', async () => {
    const t = setup({ settings: imapSettings({}, 'webhook') });
    t.add(1);
    expect(await runMailboxCheck('manual', t.deps)).toEqual({ status: 'skipped', reason: 'off' });
    expect(t.deps.connect).not.toHaveBeenCalled();
    expect(t.store.leaseOwner).toBeNull();
  });

  it('returns not_due inside the poll interval, runs on push and manual', async () => {
    const t = setup({ state: { lastCheckAt: new Date(T0.getTime() - 30_000) } });
    t.add(1);
    expect(await runMailboxCheck('schedule', t.deps)).toEqual({ status: 'skipped', reason: 'not_due' });
    expect(t.deps.connect).not.toHaveBeenCalled();

    expect(await runMailboxCheck('push', t.deps)).toMatchObject({ status: 'ok', processed: 1 });
    t.add(2);
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', processed: 1 });

    // After the interval a scheduled run goes ahead.
    t.add(3);
    t.ctx.clock = new Date(T0.getTime() + 61_000);
    expect(await runMailboxCheck('schedule', t.deps)).toMatchObject({ status: 'ok', processed: 1 });
  });

  it('uses the 300 s safety interval in idle mode', async () => {
    const t = setup({
      settings: imapSettings({ fetchMode: 'idle', pollSeconds: 60 }),
      state: { lastCheckAt: new Date(T0.getTime() - 120_000) },
    });
    t.add(1);
    expect(await runMailboxCheck('schedule', t.deps)).toEqual({ status: 'skipped', reason: 'not_due' });
    t.ctx.clock = new Date(T0.getTime() + 181_000); // 301 s after the last check
    expect(await runMailboxCheck('schedule', t.deps)).toMatchObject({ status: 'ok', processed: 1 });
  });

  it('returns busy when the lease is held', async () => {
    const t = setup();
    t.add(1);
    t.store.leaseOwner = 'someone-else';
    expect(await runMailboxCheck('manual', t.deps)).toEqual({ status: 'skipped', reason: 'busy' });
    expect(t.deps.connect).not.toHaveBeenCalled();
    expect(t.store.leaseOwner).toBe('someone-else');
  });

  it('start now: first run records UIDNEXT and processes nothing', async () => {
    const t = setup({ state: { uidValidity: null, nextUid: null, startMode: 'now' }, box: { uidValidity: 7 } });
    t.add(1); t.add(2); t.add(3);
    expect(await runMailboxCheck('manual', t.deps)).toEqual({
      status: 'ok', baselined: true, processed: 0, skipped: 0, failed: 0,
    });
    expect(t.store.state).toMatchObject({ uidValidity: 7, nextUid: 4, lastError: null, lastNewCount: 0 });
    expect(t.store.state.lastSuccessAt).toEqual(T0);
    expect(t.process).not.toHaveBeenCalled();
    expect(t.inbox()).toEqual([1, 2, 3]);
    expect(t.store.leaseOwner).toBeNull();

    // Mail that arrives after the baseline is read.
    t.add(4);
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', baselined: false, processed: 1 });
    expect(t.inbox()).toEqual([1, 2, 3]);
  });

  it('start since: processes only mail from that date on', async () => {
    const t = setup({ state: { uidValidity: null, nextUid: null, startMode: 'since', startSince: '2026-12-10' } });
    t.add(1, mail(1), new Date('2026-12-01T09:00:00Z'));
    t.add(2, mail(2), new Date('2026-12-05T09:00:00Z'));
    t.add(3, mail(3), new Date('2026-12-10T09:00:00Z'));
    t.add(4, mail(4), new Date('2026-12-15T09:00:00Z'));
    expect(await runMailboxCheck('manual', t.deps)).toEqual({
      status: 'ok', baselined: false, processed: 2, skipped: 0, failed: 0,
    });
    expect(t.client.searchUids).toHaveBeenCalledWith({ since: new Date('2026-12-10T00:00:00Z') });
    expect(t.payloads.map((p) => p.messageId)).toEqual(['<m3@example.org>', '<m4@example.org>']);
    expect(t.inbox()).toEqual([1, 2]);
    expect(t.store.state.nextUid).toBe(5);
  });

  it('start since with nothing matching starts at UIDNEXT', async () => {
    const t = setup({ state: { uidValidity: null, nextUid: null, startMode: 'since', startSince: '2026-12-20' } });
    t.add(1, mail(1), new Date('2026-12-01T09:00:00Z'));
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', processed: 0 });
    expect(t.store.state).toMatchObject({ uidValidity: 1, nextUid: 2 });
    expect(t.inbox()).toEqual([1]);
  });

  it('processes new mail and moves it to Processed', async () => {
    const t = setup();
    t.add(1); t.add(2);
    expect(await runMailboxCheck('manual', t.deps)).toEqual({
      status: 'ok', baselined: false, processed: 2, skipped: 0, failed: 0,
    });
    expect(t.payloads.map((p) => p.from)).toEqual(['customer1@example.org', 'customer2@example.org']);
    expect(t.payloads[0]).toMatchObject({ subject: 'Question 1', messageId: '<m1@example.org>' });
    expect(t.box.folders[PROCESSED]).toEqual([1, 2]);
    expect(t.inbox()).toEqual([]);
    expect(t.store.state).toMatchObject({ uidValidity: 1, nextUid: 3, lastNewCount: 2, lastError: null });
    expect(t.store.state.lastCheckAt).toEqual(T0);
    expect(t.store.state.lastSuccessAt).toEqual(T0);
  });

  it('skips automated mail to Skipped without calling process', async () => {
    const t = setup();
    t.add(1, mail(1, { headers: 'Auto-Submitted: auto-replied' }));
    t.add(2, mail(2, { from: 'Help <HELP@example.com>' }));
    t.add(3, mail(3, { from: null }));
    t.add(4, mail(4, { headers: 'Content-Type: multipart/report; report-type=delivery-status; boundary="b"' }));
    expect(await runMailboxCheck('manual', t.deps)).toEqual({
      status: 'ok', baselined: false, processed: 0, skipped: 4, failed: 0,
    });
    expect(t.process).not.toHaveBeenCalled();
    expect(t.box.folders[SKIPPED]).toEqual([1, 2, 3, 4]);
    expect(t.store.state.nextUid).toBe(5);
  });

  it('failed message stays in INBOX, is retried, and goes to Skipped after 3 attempts', async () => {
    const t = setup();
    t.add(1);
    t.process.mockImplementation(async () => ({ success: false, error: 'db down' }));

    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', processed: 0, failed: 1 });
    expect(t.inbox()).toEqual([1]);
    expect(t.store.failureRows.get('1:1')).toBe(1);
    expect(t.store.state.nextUid).toBe(2);

    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', failed: 1 });
    expect(t.inbox()).toEqual([1]);
    expect(t.store.failureRows.get('1:1')).toBe(2);

    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', failed: 1 });
    expect(t.inbox()).toEqual([]);
    expect(t.box.folders[SKIPPED]).toEqual([1]);
    expect(t.process).toHaveBeenCalledTimes(3);

    // Nothing left to retry.
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', failed: 0 });
    expect(t.process).toHaveBeenCalledTimes(3);
  });

  it('a retrying message does not block later ones', async () => {
    const t = setup({ state: { nextUid: 10 } });
    t.add(10); t.add(11);
    t.process.mockImplementation(async (p: InboundEmailPayload) =>
      p.messageId === '<m10@example.org>' ? { success: false, error: 'boom' } : { success: true });
    expect(await runMailboxCheck('manual', t.deps)).toEqual({
      status: 'ok', baselined: false, processed: 1, skipped: 0, failed: 1,
    });
    expect(t.box.folders[PROCESSED]).toEqual([11]);
    expect(t.inbox()).toEqual([10]);
    expect(t.store.state.nextUid).toBe(12);
    expect(t.store.failureRows.get('1:10')).toBe(1);

    // The retry is picked up although it is below next_uid, and succeeds now.
    t.process.mockImplementation(async () => ({ success: true }));
    t.add(12);
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', processed: 2, failed: 0 });
    expect(t.box.folders[PROCESSED]).toEqual([11, 10, 12]);
    expect(t.store.failureRows.size).toBe(0);
  });

  it('a thrown process error counts as a failed attempt', async () => {
    const t = setup();
    t.add(1);
    t.process.mockImplementation(async () => { throw new Error('kaboom'); });
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', failed: 1 });
    expect(t.store.failureRows.get('1:1')).toBe(1);
    expect(t.inbox()).toEqual([1]);
  });

  it('clears failure rows for messages that are gone', async () => {
    const t = setup({ state: { nextUid: 5 } });
    t.store.failureRows.set('1:3', 2);
    t.store.failureRows.set('9:3', 1); // other UIDVALIDITY: untouched
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', processed: 0 });
    expect([...t.store.failureRows.keys()]).toEqual(['9:3']);
  });

  it('switching off and on keeps the position and reads the gap', async () => {
    const t = setup();
    const setStart = vi.spyOn(t.store, 'setStart');
    t.add(1);
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', processed: 1 });

    t.ctx.settings = imapSettings({}, 'off');
    t.add(2); t.add(3);
    expect(await runMailboxCheck('manual', t.deps)).toEqual({ status: 'skipped', reason: 'off' });
    expect(t.inbox()).toEqual([2, 3]);

    t.ctx.settings = imapSettings();
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', baselined: false, processed: 2 });
    expect(t.box.folders[PROCESSED]).toEqual([1, 2, 3]);
    expect(setStart).not.toHaveBeenCalled();
  });

  it('a mailbox without a stored start is not read, and the run never chooses one (I3)', async () => {
    // Another mailbox's start is stored (the admin's save of this one did not store its start).
    const t = setup({ state: { fingerprint: 'old-mailbox', uidValidity: 1, nextUid: 1, startMode: 'since', startSince: '2026-01-01' } });
    const setStart = vi.spyOn(t.store, 'setStart');
    t.add(1); t.add(2);
    expect(await runMailboxCheck('manual', t.deps)).toEqual({ status: 'skipped', reason: 'not_started' });
    expect(setStart).not.toHaveBeenCalled();
    expect(t.deps.connect).not.toHaveBeenCalled();
    expect(t.store.state).toMatchObject({ fingerprint: 'old-mailbox', startMode: 'since', startSince: '2026-01-01' });
    expect(t.store.leaseOwner).toBeNull();
    expect(t.process).not.toHaveBeenCalled();

    // No stored fingerprint at all: the same.
    const u = setup({ state: { fingerprint: null, uidValidity: null, nextUid: null } });
    const setStartU = vi.spyOn(u.store, 'setStart');
    u.add(1);
    expect(await runMailboxCheck('schedule', u.deps)).toEqual({ status: 'skipped', reason: 'not_started' });
    expect(setStartU).not.toHaveBeenCalled();
    expect(u.deps.connect).not.toHaveBeenCalled();

    // Once the admin's save stores the start, the next run positions itself.
    await u.store.setStart(FP, 'since', '2026-01-01');
    expect(await runMailboxCheck('manual', u.deps)).toMatchObject({ status: 'ok', processed: 1 });
  });

  it('failure rows of a previous mailbox are never retried in a new one', async () => {
    // The old mailbox left a failure row; the new one happens to report the same UIDVALIDITY.
    const t = setup({ state: { fingerprint: 'old-mailbox', uidValidity: 1, nextUid: 2 } });
    t.store.failureRows.set('1:1', 1);
    t.add(1);
    await t.store.setStart(FP, 'now', null); // the admin saves the new mailbox
    expect(t.store.failureRows.size).toBe(0);

    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', baselined: true });
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', processed: 0, failed: 0 });
    expect(t.process).not.toHaveBeenCalled();
    expect(t.inbox()).toEqual([1]);
  });

  it('positioning drops failure rows of another UIDVALIDITY', async () => {
    const t = setup({ state: { uidValidity: null, nextUid: null }, box: { uidValidity: 9 } });
    t.store.failureRows.set('3:1', 1);
    t.store.failureRows.set('9:1', 1);
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', baselined: true });
    expect([...t.store.failureRows.keys()]).toEqual(['9:1']);
  });

  it('a mailbox change saved during the run is not overwritten', async () => {
    // Saved while a message is being processed (success path).
    const t = setup();
    t.add(1); t.add(2);
    t.process.mockImplementation(async (p: InboundEmailPayload) => {
      t.payloads.push(p);
      await t.store.setStart('new-mailbox', 'since', '2026-12-01');
      return { success: true };
    });
    expect(await runMailboxCheck('manual', t.deps)).toEqual({ status: 'skipped', reason: 'changed' });
    expect(t.store.state).toMatchObject({
      fingerprint: 'new-mailbox', startMode: 'since', startSince: '2026-12-01', uidValidity: null, nextUid: null,
    });
    expect(t.process).toHaveBeenCalledTimes(1);
    expect(t.store.leaseOwner).toBeNull();

    // Saved while a message is being processed (failure path): no failure row is written.
    const u = setup();
    u.add(1);
    u.process.mockImplementation(async () => {
      await u.store.setStart('new-mailbox', 'now', null);
      return { success: false, error: 'boom' };
    });
    expect(await runMailboxCheck('manual', u.deps)).toEqual({ status: 'skipped', reason: 'changed' });
    expect(u.store.state).toMatchObject({ fingerprint: 'new-mailbox', uidValidity: null, nextUid: null });
    expect(u.store.failureRows.size).toBe(0);
    expect(u.inbox()).toEqual([1]);

    // Saved while a skipped message is being filed.
    const v = setup();
    v.add(1, mail(1, { headers: 'Auto-Submitted: auto-replied' }));
    const realMove = v.client.moveTo;
    v.client.moveTo = vi.fn(async (uid: number, folder: string) => {
      await v.store.setStart('new-mailbox', 'now', null);
      return realMove(uid, folder);
    });
    expect(await runMailboxCheck('manual', v.deps)).toEqual({ status: 'skipped', reason: 'changed' });
    expect(v.store.state).toMatchObject({ fingerprint: 'new-mailbox', uidValidity: null, nextUid: null });
  });

  it('UIDVALIDITY change re-reads mail since the last success minus one day', async () => {
    const lastSuccess = new Date('2026-12-20T12:00:00Z');
    const t = setup({ state: { uidValidity: 1, nextUid: 50, lastSuccessAt: lastSuccess }, box: { uidValidity: 2 } });
    t.add(1, mail(1), new Date('2026-12-18T09:00:00Z'));
    t.add(2, mail(2), new Date('2026-12-19T13:00:00Z'));
    t.add(3, mail(3), new Date('2026-12-21T09:00:00Z'));
    t.store.failureRows.set('1:1', 2); // from the old numbering: dropped on re-positioning
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', baselined: false, processed: 2 });
    expect(t.store.failureRows.size).toBe(0);
    warn.mockRestore();
    expect(t.client.searchUids).toHaveBeenCalledWith({ since: new Date('2026-12-19T12:00:00Z') });
    expect(t.payloads.map((p) => p.messageId)).toEqual(['<m2@example.org>', '<m3@example.org>']);
    expect(t.inbox()).toEqual([1]);
    expect(t.store.state).toMatchObject({
      uidValidity: 2, nextUid: 4, lastNewCount: 2,
      lastError: 'The server renumbered the mailbox (UIDVALIDITY changed); re-reading mail since 2026-12-19.',
    });
    expect(t.store.state.lastSuccessAt).toEqual(T0);

    // The next ordinary run clears the warning.
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', processed: 0 });
    expect(t.store.state.lastError).toBeNull();
  });

  it('a message whose source fails to parse is retried and goes to Skipped after 3 attempts', async () => {
    const t = setup();
    t.add(1, 'BROKEN');
    t.deps.parse = async (src: Buffer) => {
      if (src.toString() === 'BROKEN') throw new Error('Unparseable message');
      return simpleParser(src);
    };
    for (let run = 1; run <= 2; run++) {
      expect(await runMailboxCheck('manual', t.deps)).toEqual({
        status: 'ok', baselined: false, processed: 0, skipped: 0, failed: 1,
      });
      expect(t.inbox()).toEqual([1]);
      expect(t.store.failureRows.get('1:1')).toBe(run);
      expect(t.store.state.nextUid).toBe(2);
      expect(t.store.state.lastError).toBeNull();
    }
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', failed: 1 });
    expect(t.inbox()).toEqual([]);
    expect(t.box.folders[SKIPPED]).toEqual([1]);
    expect(t.store.failureRows.size).toBe(0);
    expect(t.process).not.toHaveBeenCalled();
  });

  it('a parse failure does not stop later messages in the same run', async () => {
    const t = setup();
    t.add(1, 'BROKEN'); t.add(2); t.add(3);
    t.deps.parse = async (src: Buffer) => {
      if (src.toString() === 'BROKEN') throw new Error('Unparseable message');
      return simpleParser(src);
    };
    // A fetch that fails for one message (not a connection problem) is a message failure too.
    const realFetch = t.client.fetchSource;
    t.client.fetchSource = vi.fn(async (uid: number) => {
      if (uid === 2) throw new Error('Message UID 2 not found');
      return realFetch(uid);
    });
    expect(await runMailboxCheck('manual', t.deps)).toEqual({
      status: 'ok', baselined: false, processed: 1, skipped: 0, failed: 2,
    });
    expect(t.box.folders[PROCESSED]).toEqual([3]);
    expect(t.inbox()).toEqual([1, 2]);
    expect(t.store.failureRows.get('1:1')).toBe(1);
    expect(t.store.failureRows.get('1:2')).toBe(1);
    expect(t.store.state.nextUid).toBe(4);
  });

  it('crash between process and move does not double-process', async () => {
    const t = setup();
    t.add(1);
    const realMove = t.client.moveTo;
    t.client.moveTo = vi.fn()
      .mockRejectedValueOnce(new Error('Connection reset'))
      .mockImplementation(realMove);

    expect(await runMailboxCheck('manual', t.deps)).toEqual({ status: 'error', error: 'Connection reset' });
    expect(t.inbox()).toEqual([1]);
    expect(t.store.failureRows.size).toBe(0);
    expect(t.store.state.nextUid).toBe(1);

    // processInboundEmail's Message-ID claim makes the second call a no-op success.
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', processed: 1 });
    expect(t.process).toHaveBeenCalledTimes(2);
    expect(t.payloads[0].messageId).toBe('<m1@example.org>');
    expect(t.payloads[1].messageId).toBe('<m1@example.org>');
    expect(t.box.folders[PROCESSED]).toEqual([1]);
  });

  it('stops after 50 messages', async () => {
    const t = setup();
    for (let uid = 1; uid <= 60; uid++) t.add(uid);
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', processed: 50 });
    expect(t.inbox()).toEqual([51, 52, 53, 54, 55, 56, 57, 58, 59, 60]);
    expect(t.store.state.nextUid).toBe(51);
  });

  it('stops taking new messages when the run budget is spent', async () => {
    const t = setup();
    for (let uid = 1; uid <= 5; uid++) t.add(uid);
    t.process.mockImplementation(async (p: InboundEmailPayload) => {
      t.payloads.push(p);
      t.ctx.clock = new Date(t.ctx.clock.getTime() + RUN_BUDGET_MS / 2);
      return { success: true };
    });
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', processed: 2 });
    expect(t.inbox()).toEqual([3, 4, 5]);
    expect(t.store.state.nextUid).toBe(3);
  });

  it('stops without filing when settings change after the lease', async () => {
    // Mode switched off between the due check and the lease.
    const t = setup();
    t.add(1);
    const settings = vi.fn()
      .mockResolvedValueOnce(imapSettings())
      .mockResolvedValue(imapSettings({}, 'off'));
    t.deps.settings = settings;
    expect(await runMailboxCheck('manual', t.deps)).toEqual({ status: 'skipped', reason: 'changed' });
    expect(t.deps.connect).not.toHaveBeenCalled();
    expect(t.store.leaseOwner).toBeNull();
    expect(t.store.state.lastCheckAt).toBeNull();

    // Mailbox changed while the run was going: the current message is not processed or filed.
    const u = setup();
    u.add(1); u.add(2);
    u.deps.settings = vi.fn()
      .mockResolvedValueOnce(imapSettings())
      .mockResolvedValueOnce(imapSettings())
      .mockResolvedValueOnce(imapSettings())
      .mockResolvedValue(imapSettings({ host: 'other.example.com' }));
    expect(await runMailboxCheck('manual', u.deps)).toEqual({ status: 'skipped', reason: 'changed' });
    expect(u.process).toHaveBeenCalledTimes(1);
    expect(u.box.folders[PROCESSED]).toEqual([1]);
    expect(u.inbox()).toEqual([2]);
    expect(u.store.failureRows.size).toBe(0);
    expect(u.store.state.nextUid).toBe(2);
    expect(u.store.leaseOwner).toBeNull();
    expect(u.client.close).toHaveBeenCalled();
  });

  it('connection error releases the lease and records the error without failing any message', async () => {
    const lastSuccess = new Date('2026-12-22T08:00:00Z');
    const t = setup({ state: { lastSuccessAt: lastSuccess } });
    t.add(1);
    t.deps.connect = vi.fn(async () => { throw new Error('Authentication failed: bad password'); });
    expect(await runMailboxCheck('manual', t.deps)).toEqual({ status: 'error', error: 'Authentication failed: bad password' });
    expect(t.store.leaseOwner).toBeNull();
    expect(t.store.state).toMatchObject({ lastError: 'Authentication failed: bad password', lastCheckAt: T0, lastSuccessAt: lastSuccess });
    expect(t.store.failureRows.size).toBe(0);
    expect(t.process).not.toHaveBeenCalled();

    // An IMAP error in the middle of the run is the same.
    const u = setup();
    u.add(1); u.add(2);
    u.client.fetchSource = vi.fn(async (uid: number) => {
      if (uid === 2) throw new Error('Connection closed');
      return Buffer.from(mail(uid));
    });
    expect(await runMailboxCheck('manual', u.deps)).toEqual({ status: 'error', error: 'Connection closed' });
    expect(u.box.folders[PROCESSED]).toEqual([1]);
    expect(u.store.state).toMatchObject({ nextUid: 2, lastError: 'Connection closed' });
    expect(u.store.failureRows.size).toBe(0);
    expect(u.store.leaseOwner).toBeNull();
    expect(u.client.close).toHaveBeenCalled();
  });

  it('reports a missing password as an error', async () => {
    const t = setup();
    t.deps.password = async () => null;
    const r = await runMailboxCheck('manual', t.deps);
    expect(r.status).toBe('error');
    expect(t.deps.connect).not.toHaveBeenCalled();
    expect(t.store.state.lastError).toMatch(/password/i);
    expect(t.store.leaseOwner).toBeNull();
  });

  it('uses the fallback Message-ID for mail without one', async () => {
    const t = setup({ state: { nextUid: 7 }, box: { uidValidity: 5 } });
    t.store.state.uidValidity = 5;
    t.add(7, mail(7, { noMessageId: true }));
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ status: 'ok', processed: 1 });
    expect(t.payloads[0].messageId).toBe('<imap-5-7@helpdesk.local>');
  });

  it('always releases the lease', async () => {
    const t = setup();
    t.add(1);
    t.process.mockImplementation(async () => { throw new Error('unexpected'); });
    await runMailboxCheck('manual', t.deps);
    expect(t.store.leaseOwner).toBeNull();

    // Even when the store itself fails mid-run.
    const u = setup();
    u.add(1);
    u.store.setPosition = vi.fn(async () => { throw new Error('db gone'); });
    expect(await runMailboxCheck('manual', u.deps)).toEqual({ status: 'error', error: 'db gone' });
    expect(u.store.leaseOwner).toBeNull();
  });
});

describe('runMailboxCheck: sender check and error handling', () => {
  const twoHeaders = 'Authentication-Results: forged.host; dmarc=pass header.from=example.org\r\n' +
    'Authentication-Results: mx.example.com; spf=none';

  it('passes the trusted authserv-id to the sender check (R11)', async () => {
    const t = setup({ settings: imapSettings({ authservId: 'mx.example.com' }) });
    t.add(1, mail(1, { headers: twoHeaders }));
    await runMailboxCheck('manual', t.deps);
    expect(t.payloads[0].senderVerified).toBe(false);

    const u = setup();
    u.add(1, mail(1, { headers: twoHeaders }));
    await runMailboxCheck('manual', u.deps);
    expect(u.payloads[0].senderVerified).toBe(true);
  });

  it('skips dmarc=fail only from the trusted server', async () => {
    const forgedFail = 'Authentication-Results: forged.host; dmarc=fail header.from=example.org\r\n' +
      'Authentication-Results: mx.example.com; dmarc=pass header.from=example.org';
    const t = setup({ settings: imapSettings({ authservId: 'mx.example.com' }) });
    t.add(1, mail(1, { headers: forgedFail }));
    expect(await runMailboxCheck('manual', t.deps)).toMatchObject({ processed: 1, skipped: 0 });
    expect(t.payloads[0].senderVerified).toBe(true);
  });

  it.each(['StateLogout', 'NoMailboxSelected', 'ETHROTTLE', 'ClosedAfterConnectTLS'])(
    'treats imapflow %s as a connection error, not a message failure (H3)',
    async (code) => {
      const t = setup();
      t.add(1);
      t.client.fetchSource = vi.fn(async () => { throw Object.assign(new Error('Command failed'), { code }); });
      expect(await runMailboxCheck('manual', t.deps)).toEqual({ status: 'error', error: 'Command failed' });
      expect(t.store.failureRows.size).toBe(0);
      expect(t.inbox()).toEqual([1]);
    },
  );

  it('fails the run when the SMTP sender cannot be read for the loop guard (H9)', async () => {
    const fake = fakeSupabase((q) => (q.table === 'email_config'
      ? { data: null, error: { message: 'email_config unavailable' } }
      : { data: [] }));
    vi.mocked(createServiceRoleClient).mockReturnValue(fake.client as never);
    const t = setup();
    t.add(1);
    delete t.deps.ownAddresses;
    const r = await runMailboxCheck('manual', t.deps);
    expect(r).toMatchObject({ status: 'error' });
    expect((r as { error: string }).error).toContain('email_config unavailable');
    expect(t.process).not.toHaveBeenCalled();
    expect(t.inbox()).toEqual([1]);
  });
});
