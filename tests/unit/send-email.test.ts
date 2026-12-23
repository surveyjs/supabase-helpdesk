import { vi, describe, it, expect, beforeEach } from 'vitest';
import { fakeSupabase } from '../helpers/fake-supabase';

const sendMail = vi.fn().mockResolvedValue({});
const createTransport = vi.fn(() => ({ sendMail }));
vi.mock('nodemailer', () => ({ default: { createTransport: (...a: unknown[]) => (createTransport as (...x: unknown[]) => unknown)(...a) } }));
vi.mock('@/lib/supabase/server', () => ({ createServiceRoleClient: vi.fn() }));
vi.mock('@/lib/email/settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email/settings')>()),
  getIncomingMailSettings: vi.fn(),
  getSecret: vi.fn(),
}));

import { createServiceRoleClient } from '@/lib/supabase/server';
import { getIncomingMailSettings, getSecret, type IncomingMailSettings } from '@/lib/email/settings';
import { sendEmail, ticketMessageId, TICKET_MESSAGE_ID_RE, __resetMailSettingsCacheForTests } from '@/lib/email/send';

function settings(over: Partial<IncomingMailSettings> = {}, username = ''): IncomingMailSettings {
  return {
    mode: 'off',
    replyToAddress: '',
    imap: { host: '', port: 993, tls: true, username, folder: 'INBOX', processedFolder: 'p', skippedFolder: 's', fetchMode: 'poll', pollSeconds: 60, authservId: '' },
    ...over,
  };
}

function setup(column = '') {
  const fake = fakeSupabase(() => ({
    data: { smtp_host: 'smtp.x.test', smtp_port: 587, smtp_username: 'u', smtp_password: column, sender_email: 'noreply@x.test', sender_name: 'HD', is_verified: true },
  }));
  vi.mocked(createServiceRoleClient).mockReturnValue(fake.client as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetMailSettingsCacheForTests();
  vi.mocked(getSecret).mockResolvedValue(null);
  vi.mocked(getIncomingMailSettings).mockResolvedValue(settings());
});

const sent = () => sendMail.mock.calls[0][0] as Record<string, unknown>;

describe('sendEmail', () => {
  it('uses the Vault SMTP password', async () => {
    setup('');
    vi.mocked(getSecret).mockResolvedValue('v-pass');
    expect(await sendEmail('a@b.test', 'Hi', '<p>x</p>')).toBe(true);
    expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({ auth: { user: 'u', pass: 'v-pass' } }));
  });

  it('falls back to the column while Vault is empty', async () => {
    setup('old');
    await sendEmail('a@b.test', 'Hi', '<p>x</p>');
    expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({ auth: { user: 'u', pass: 'old' } }));
  });

  it('falls back to the column when the Vault read throws', async () => {
    setup('old');
    vi.mocked(getSecret).mockRejectedValue(new Error('rpc down'));
    expect(await sendEmail('a@b.test', 'Hi', '<p>x</p>')).toBe(true);
    expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({ auth: { user: 'u', pass: 'old' } }));
  });

  it('sets Reply-To and the ticket prefix whenever inbound mode is not off', async () => {
    setup();
    vi.mocked(getIncomingMailSettings).mockResolvedValue(settings({ mode: 'imap' }, 'help@x.test'));
    await sendEmail('a@b.test', 'Hello', '<p>x</p>', { ticketId: 7 });
    expect(sent().replyTo).toBe('help@x.test');
    expect(sent().subject).toBe('[Ticket #7] Hello');
  });

  it('no Reply-To or ticket prefix when mode is off', async () => {
    setup();
    await sendEmail('a@b.test', 'Hello', '<p>x</p>', { ticketId: 7 });
    expect(sent().replyTo).toBeUndefined();
    expect(sent().subject).toBe('Hello');
  });

  it('still sets the Message-ID when mode is off', async () => {
    setup();
    await sendEmail('a@b.test', 'Hello', '<p>x</p>', { ticketId: 7 });
    expect(sent().messageId).toMatch(TICKET_MESSAGE_ID_RE);
  });

  it('ticket mail carries our Message-ID', async () => {
    setup();
    vi.mocked(getIncomingMailSettings).mockResolvedValue(settings({ mode: 'imap' }, 'help@x.test'));
    await sendEmail('a@b.test', 'Hello', '<p>x</p>', { ticketId: 7 });
    const m = TICKET_MESSAGE_ID_RE.exec(String(sent().messageId));
    expect(m?.[1]).toBe('7');
    expect(m?.[2]).toBe('x.test');
  });

  it('mail without a ticketId keeps the default Message-ID', async () => {
    setup();
    await sendEmail('a@b.test', 'Hello', '<p>x</p>');
    expect(sent().messageId).toBeUndefined();
  });

  it('ticketMessageId uses the sender domain and random hex', () => {
    expect(ticketMessageId(12, 'a@d.test')).toMatch(/^<ticket-12\.[0-9a-f]{16}@d\.test>$/);
  });
});
