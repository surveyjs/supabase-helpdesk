import { describe, it, expect } from 'vitest';
import { mailboxStatusLines } from '@/app/(main)/admin/email/mailbox-status';

const fmt = (iso: string) => iso.slice(11, 16);
const base = { lastCheckAt: null, lastSuccessAt: null, lastError: null, lastNewCount: null };

describe('mailboxStatusLines', () => {
  it('says not checked yet before the first check', () => {
    expect(mailboxStatusLines(base, fmt)).toEqual([{ text: 'Not checked yet', tone: 'neutral' }]);
  });

  it('shows the new count and OK after a successful check', () => {
    const at = '2026-12-20T12:01:00.000Z';
    expect(mailboxStatusLines({ ...base, lastCheckAt: at, lastSuccessAt: at, lastNewCount: 2 }, fmt))
      .toEqual([{ text: 'Last check 12:01 · 2 new · OK', tone: 'ok' }]);
  });

  it('shows the error and the last success when the last check failed', () => {
    expect(mailboxStatusLines({
      ...base,
      lastCheckAt: '2026-12-20T12:05:00.000Z',
      lastSuccessAt: '2026-12-20T11:00:00.000Z',
      lastError: 'Authentication failed',
      lastNewCount: 0,
    }, fmt)).toEqual([
      { text: 'Last check 12:05 · Authentication failed', tone: 'error' },
      { text: 'Last successful check 11:00', tone: 'neutral' },
    ]);
  });

  it('shows only the error when no check ever succeeded', () => {
    expect(mailboxStatusLines({ ...base, lastCheckAt: '2026-12-20T12:05:00.000Z', lastError: 'Connection refused' }, fmt))
      .toEqual([{ text: 'Last check 12:05 · Connection refused', tone: 'error' }]);
  });

  it('treats an error stored by a successful run as a warning', () => {
    const at = '2026-12-20T12:05:00.000Z';
    expect(mailboxStatusLines({ ...base, lastCheckAt: at, lastSuccessAt: at, lastError: 'UIDVALIDITY changed', lastNewCount: 1 }, fmt))
      .toEqual([
        { text: 'Last check 12:05 · 1 new · OK', tone: 'ok' },
        { text: 'UIDVALIDITY changed', tone: 'warning' },
      ]);
  });

  it('asks for a start choice when no start point is stored for the saved mailbox (I3)', () => {
    const at = '2026-12-20T12:01:00.000Z';
    expect(mailboxStatusLines({ ...base, lastCheckAt: at, lastSuccessAt: at, lastNewCount: 0 }, fmt, { needsStart: true }))
      .toEqual([
        { text: 'Last check 12:01 · 0 new · OK', tone: 'ok' },
        { text: 'Choose where to start reading: save the incoming mail settings again.', tone: 'warning' },
      ]);
    expect(mailboxStatusLines(base, fmt, { needsStart: true })).toEqual([
      { text: 'Not checked yet', tone: 'neutral' },
      { text: 'Choose where to start reading: save the incoming mail settings again.', tone: 'warning' },
    ]);
  });

  it('says staff verification trusts the topmost header when no trusted server is set (R11)', () => {
    expect(mailboxStatusLines(base, fmt, { trustsTopmost: true })).toEqual([
      { text: 'Not checked yet', tone: 'neutral' },
      { text: 'Staff senders are verified by the topmost Authentication-Results header (no trusted server set).', tone: 'neutral' },
    ]);
  });
});
