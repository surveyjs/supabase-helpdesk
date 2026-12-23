import { beforeEach, describe, expect, it, vi } from 'vitest';

const updates: { key: string; value: string }[] = [];
const order: string[] = [];
let updateOutcome: (key: string) => { data: { key: string }[]; error: { message: string } | null } = (key) => ({ data: [{ key }], error: null });
const supabase = {
  from: vi.fn(() => ({
    update: (row: { value: string }) => ({
      eq: (_c: string, key: string) => ({
        select: () => { updates.push({ key, value: row.value }); order.push('update'); return Promise.resolve(updateOutcome(key)); },
      }),
    }),
  })),
};
const logAudit = vi.fn();
vi.mock('@/lib/actions/_admin-helpers', () => ({
  requireAdminRole: vi.fn(async () => ({ supabase, user: { id: 'u1' }, profile: { id: 'u1', role: 'admin' } })),
  logAudit: (...a: unknown[]) => logAudit(...a),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const getSecret = vi.fn();
const setSecret = vi.fn();
vi.mock('@/lib/email/settings', async (orig) => ({
  ...(await orig<typeof import('@/lib/email/settings')>()),
  getSecret: (...a: unknown[]) => getSecret(...a),
  setSecret: (...a: unknown[]) => setSecret(...a),
  getIncomingMailSettings: vi.fn(async () => ({
    mode: 'imap', replyToAddress: '',
    imap: { host: 'h', port: 993, tls: true, username: 'u', folder: 'INBOX', processedFolder: 'P', skippedFolder: 'S', fetchMode: 'poll', pollSeconds: 60, authservId: '' },
  })),
  mailboxFingerprint: vi.fn(() => 'fp'),
}));

const store = { read: vi.fn(), setStart: vi.fn() };
vi.mock('@/lib/email/inbound/mailbox-state', () => ({ supabaseMailboxStore: () => store }));
const testImap = vi.fn();
vi.mock('@/lib/email/inbound/imap-client', () => ({ testImap: (...a: unknown[]) => testImap(...a) }));
const runMailboxCheck = vi.fn();
vi.mock('@/lib/email/inbound/imap-fetch', () => ({ runMailboxCheck: (...a: unknown[]) => runMailboxCheck(...a) }));

import { saveIncomingMailSettings, testImapConnection, checkMailboxNow, getMailboxStatus } from '@/lib/actions/mailbox';

function form(over: Record<string, string> = {}) {
  const f = new FormData();
  const base: Record<string, string> = {
    inbound_mode: 'imap', reply_to_address: '', imap_host: 'imap.x.com', imap_port: '993', imap_tls: 'on',
    imap_username: 'help@x.com', imap_password: 'secret', imap_folder: 'INBOX',
    imap_processed_folder: 'HelpDesk/Processed', imap_skipped_folder: 'HelpDesk/Skipped',
    imap_fetch_mode: 'poll', imap_poll_seconds: '60', start_mode: 'now', start_since: '',
  };
  for (const [k, v] of Object.entries({ ...base, ...over })) f.set(k, v);
  return f;
}

beforeEach(() => {
  updates.length = 0;
  order.length = 0;
  updateOutcome = (key) => ({ data: [{ key }], error: null });
  vi.clearAllMocks();
  store.setStart.mockImplementation(async () => { order.push('setStart'); });
  setSecret.mockImplementation(async () => { order.push('setSecret'); });
  getSecret.mockResolvedValue(null);
  store.read.mockResolvedValue({ fingerprint: 'fp', lastCheckAt: null, lastSuccessAt: null, lastError: null, lastNewCount: null });
});

describe('saveIncomingMailSettings', () => {
  it('blank password keeps the stored one', async () => {
    getSecret.mockResolvedValue('stored');
    const r = await saveIncomingMailSettings(form({ imap_password: '' }));
    expect(r.error).toBeUndefined();
    expect(setSecret).not.toHaveBeenCalled();
  });
  it('imap requires a password when none is stored', async () => {
    const r = await saveIncomingMailSettings(form({ imap_password: '' }));
    expect(r.error).toBeTruthy();
    expect(updates).toHaveLength(0);
  });
  it('webhook requires a valid reply-to address', async () => {
    expect((await saveIncomingMailSettings(form({ inbound_mode: 'webhook', reply_to_address: 'nope' }))).error).toBeTruthy();
    expect((await saveIncomingMailSettings(form({ inbound_mode: 'webhook', reply_to_address: '' }))).error).toBeTruthy();
    expect((await saveIncomingMailSettings(form({ inbound_mode: 'webhook', reply_to_address: 'a@b.co' }))).error).toBeUndefined();
  });
  it('poll seconds are clamped', async () => {
    await saveIncomingMailSettings(form({ imap_poll_seconds: '5' }));
    expect(updates.find((u) => u.key === 'imap_poll_seconds')?.value).toBe('30');
  });
  it('saves the trusted Authentication-Results server, trimmed and lower-cased (R11)', async () => {
    await saveIncomingMailSettings(form({ imap_authserv_id: '  MX.Example.com ' }));
    expect(updates.find((u) => u.key === 'imap_authserv_id')?.value).toBe('mx.example.com');
    updates.length = 0;
    await saveIncomingMailSettings(form());
    expect(updates.find((u) => u.key === 'imap_authserv_id')?.value).toBe('');
  });
  it('rejects a trusted server value with spaces or separators', async () => {
    for (const v of ['mx example.com', 'mx.example.com;', '(mx)', '"mx"']) {
      expect((await saveIncomingMailSettings(form({ imap_authserv_id: v }))).error).toMatch(/Authentication-Results/);
    }
    expect(updates).toHaveLength(0);
  });
  it('invalid port is rejected', async () => {
    for (const p of ['0', '70000', 'abc', '1.5']) {
      expect((await saveIncomingMailSettings(form({ imap_port: p }))).error).toBeTruthy();
    }
    expect(updates).toHaveLength(0);
  });
  it('new mailbox stores the start choice', async () => {
    store.read.mockResolvedValue({ fingerprint: 'other' });
    await saveIncomingMailSettings(form({ start_mode: 'since', start_since: '2026-12-20' }));
    expect(store.setStart).toHaveBeenCalledWith('fp', 'since', '2026-12-20');
  });
  it('same mailbox keeps the read position', async () => {
    await saveIncomingMailSettings(form());
    expect(store.setStart).not.toHaveBeenCalled();
  });
  it('switching to webhook does not touch the read position', async () => {
    store.read.mockResolvedValue({ fingerprint: null });
    await saveIncomingMailSettings(form({ inbound_mode: 'webhook', reply_to_address: 'a@b.co' }));
    expect(store.setStart).not.toHaveBeenCalled();
  });
  it('since without a date is rejected', async () => {
    store.read.mockResolvedValue({ fingerprint: 'other' });
    const r = await saveIncomingMailSettings(form({ start_mode: 'since', start_since: '' }));
    expect(r.error).toBeTruthy();
    expect(updates).toHaveLength(0);
    expect(store.setStart).not.toHaveBeenCalled();
  });
  it('audit log never contains the password', async () => {
    await saveIncomingMailSettings(form());
    expect(logAudit).toHaveBeenCalledTimes(1);
    const args = logAudit.mock.calls[0];
    expect(args[1]).toBe('u1');
    expect(args[2]).toBe('update_incoming_mail_settings');
    expect(JSON.stringify(args)).not.toContain('secret');
    expect((args[5] as { password_changed: boolean }).password_changed).toBe(true);
    expect(setSecret).toHaveBeenCalledWith('imap_password', 'secret');
  });
});

describe('saveIncomingMailSettings failure handling', () => {
  const newMailbox = () => store.read.mockResolvedValue({ fingerprint: 'other' });

  it('writes settings, then the start point, then the password', async () => {
    newMailbox();
    await saveIncomingMailSettings(form());
    const first = order.indexOf('setStart');
    expect(order.lastIndexOf('update')).toBeLessThan(first);
    expect(first).toBeLessThan(order.indexOf('setSecret'));
  });
  it('a failed settings write stores neither start point nor password', async () => {
    newMailbox();
    updateOutcome = () => ({ data: [], error: { message: 'db down' } });
    const r = await saveIncomingMailSettings(form());
    expect(r.error).toMatch(/settings/i);
    expect(store.setStart).not.toHaveBeenCalled();
    expect(setSecret).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
  });
  it('an update that matches no row is an error naming the key', async () => {
    updateOutcome = (key) => ({ data: key === 'imap_host' ? [] : [{ key }], error: null });
    const r = await saveIncomingMailSettings(form());
    expect(r.error).toContain('imap_host');
    expect(setSecret).not.toHaveBeenCalled();
  });
  it('setStart throwing is returned as an error and skips the password', async () => {
    newMailbox();
    store.setStart.mockRejectedValue(new Error('boom'));
    const r = await saveIncomingMailSettings(form());
    expect(r.error).toMatch(/start point/i);
    expect(setSecret).not.toHaveBeenCalled();
  });
  it('setSecret throwing is returned as an error naming the password', async () => {
    setSecret.mockRejectedValue(new Error('vault'));
    const r = await saveIncomingMailSettings(form());
    expect(r.error).toMatch(/password/i);
  });
});

describe('checkMailboxNow', () => {
  it('maps results to messages', async () => {
    runMailboxCheck.mockResolvedValueOnce({ status: 'ok', baselined: false, processed: 3, skipped: 2, failed: 1 });
    expect((await checkMailboxNow()).message).toBe('Checked: 3 new, 2 skipped, 1 failed');
    runMailboxCheck.mockResolvedValueOnce({ status: 'ok', baselined: true, processed: 0, skipped: 0, failed: 0 });
    expect((await checkMailboxNow()).message).toBe('Connected. Mail that arrives from now on will be read.');
    runMailboxCheck.mockResolvedValueOnce({ status: 'skipped', reason: 'busy' });
    expect((await checkMailboxNow()).message).toBe('A check is already running.');
    runMailboxCheck.mockResolvedValueOnce({ status: 'error', error: 'boom' });
    expect((await checkMailboxNow()).error).toBe('boom');
  });
  it('asks the admin to save again when no start point is stored (I3)', async () => {
    runMailboxCheck.mockResolvedValueOnce({ status: 'skipped', reason: 'not_started' });
    expect((await checkMailboxNow()).error).toBe('Choose where to start reading: save the incoming mail settings again.');
  });
});

describe('testImapConnection', () => {
  it('uses the stored password when the field is blank', async () => {
    getSecret.mockResolvedValue('stored');
    testImap.mockResolvedValue({ ok: true, messages: 4, missingFolders: ['HelpDesk/Processed'], newest: { authservId: 'mx.x.com' } });
    const r = await testImapConnection(form({ imap_password: '', imap_authserv_id: 'mx.x.com' }));
    expect(testImap.mock.calls[0][0].password).toBe('stored');
    expect(r.message).toBe('Connected. 4 messages in INBOX. Will create: HelpDesk/Processed.'
      + ' Newest message: Authentication-Results added by mx.x.com.');
  });
  it('reports the newest message\'s authserv-id and that the topmost header is trusted when none is set (R11)', async () => {
    testImap.mockResolvedValue({ ok: true, messages: 2, missingFolders: [], newest: { authservId: 'mx.x.com' } });
    const r = await testImapConnection(form());
    expect(r.message).toBe('Connected. 2 messages in INBOX. Newest message: Authentication-Results added by mx.x.com.'
      + ' No trusted server is set, so staff senders are verified by the topmost Authentication-Results header.');
  });
  it('says when the newest message has no Authentication-Results header, or the folder is empty', async () => {
    testImap.mockResolvedValue({ ok: true, messages: 2, missingFolders: [], newest: { authservId: null } });
    expect((await testImapConnection(form({ imap_authserv_id: 'mx.x.com' }))).message)
      .toBe('Connected. 2 messages in INBOX. No Authentication-Results header found on the newest message.');
    testImap.mockResolvedValue({ ok: true, messages: 0, missingFolders: [], newest: { empty: true } });
    expect((await testImapConnection(form({ imap_authserv_id: 'mx.x.com' }))).message)
      .toBe('Connected. 0 messages in INBOX. INBOX is empty, so no Authentication-Results header could be read.');
  });
  it('says when the newest message\'s header names no server', async () => {
    testImap.mockResolvedValue({ ok: true, messages: 2, missingFolders: [], newest: { authservId: '' } });
    expect((await testImapConnection(form({ imap_authserv_id: 'mx.x.com' }))).message)
      .toBe('Connected. 2 messages in INBOX. The newest message\'s Authentication-Results header names no server,'
        + ' so it cannot match a trusted server.');
  });
  it('warns when the newest message was stamped by a different server than the trusted one', async () => {
    testImap.mockResolvedValue({ ok: true, messages: 2, missingFolders: [], newest: { authservId: 'mx.other.com' } });
    expect((await testImapConnection(form({ imap_authserv_id: 'mx.x.com' }))).message)
      .toBe('Connected. 2 messages in INBOX. Newest message: Authentication-Results added by mx.other.com.'
        + ' That is not the trusted server you entered (mx.x.com).');
  });
  it('asks for a password when none exists', async () => {
    expect((await testImapConnection(form({ imap_password: '' }))).error).toBe('Enter the mailbox password.');
  });
});

describe('getMailboxStatus', () => {
  it('returns ISO strings and never the password', async () => {
    getSecret.mockResolvedValue('stored');
    store.read.mockResolvedValue({ fingerprint: 'fp', lastCheckAt: new Date('2026-12-23T10:00:00Z'), lastSuccessAt: null, lastError: null, lastNewCount: 2 });
    const s = await getMailboxStatus();
    expect(s).toEqual({ lastCheckAt: '2026-12-23T10:00:00.000Z', lastSuccessAt: null, lastError: null, lastNewCount: 2, hasPassword: true, storedFingerprint: 'fp' });
  });
});
