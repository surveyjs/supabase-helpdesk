import { describe, it, expect } from 'vitest';
import {
  clampPollSeconds,
  parseIncomingMailSettings,
  mailboxFingerprint,
  supportAddress,
} from '@/lib/email/settings';

describe('mail settings', () => {
  it('clampPollSeconds clamps to 30..3600 and defaults NaN to 60', () => {
    expect(clampPollSeconds(5)).toBe(30);
    expect(clampPollSeconds(99999)).toBe(3600);
    expect(clampPollSeconds(NaN)).toBe(60);
    expect(clampPollSeconds(120)).toBe(120);
  });

  it('parseIncomingMailSettings applies defaults for missing keys', () => {
    const s = parseIncomingMailSettings([]);
    expect(s.mode).toBe('off');
    expect(s.imap).toMatchObject({
      port: 993, tls: true, folder: 'INBOX',
      processedFolder: 'HelpDesk/Processed', skippedFolder: 'HelpDesk/Skipped',
      fetchMode: 'poll', pollSeconds: 60,
    });
  });

  it('parseIncomingMailSettings reads the trusted authserv-id, empty by default (R11)', () => {
    expect(parseIncomingMailSettings([]).imap.authservId).toBe('');
    expect(parseIncomingMailSettings([{ key: 'imap_authserv_id', value: ' mx.example.com ' }]).imap.authservId)
      .toBe('mx.example.com');
  });

  it('parseIncomingMailSettings treats an unknown mode as off', () => {
    expect(parseIncomingMailSettings([{ key: 'inbound_email_mode', value: 'bogus' }]).mode).toBe('off');
    expect(parseIncomingMailSettings([{ key: 'inbound_email_mode', value: 'imap' }]).mode).toBe('imap');
  });

  it('mailboxFingerprint ignores case of host and user but not folder', () => {
    const base = { port: 993, username: 'Help@X.com', folder: 'INBOX' };
    expect(mailboxFingerprint({ ...base, host: 'IMAP.X.com' }))
      .toBe(mailboxFingerprint({ ...base, host: 'imap.x.com', username: 'help@x.com' }));
    expect(mailboxFingerprint({ ...base, host: 'imap.x.com' }))
      .not.toBe(mailboxFingerprint({ ...base, host: 'imap.x.com', folder: 'Support' }));
  });

  it('supportAddress prefers the explicit address, then an email-like IMAP user, then the sender', () => {
    const mk = (mode: 'imap' | 'webhook', reply: string, user: string) =>
      parseIncomingMailSettings([
        { key: 'inbound_email_mode', value: mode },
        { key: 'inbound_email_reply_to_address', value: reply },
        { key: 'imap_username', value: user },
      ]);
    expect(supportAddress(mk('imap', 'r@x.com', 'u@x.com'), 's@x.com')).toBe('r@x.com');
    expect(supportAddress(mk('imap', '', 'u@x.com'), 's@x.com')).toBe('u@x.com');
    expect(supportAddress(mk('imap', '', 'plainuser'), 's@x.com')).toBe('s@x.com');
    expect(supportAddress(mk('webhook', '', 'u@x.com'), 's@x.com')).toBe('s@x.com');
  });
});
