import type { MailboxStatus } from '@/lib/actions/mailbox';

export type StatusLine = { text: string; tone: 'neutral' | 'ok' | 'warning' | 'error' };

/**
 * The status line under the incoming mail form. A check failed when it stored an
 * error and did not succeed afterwards; an error next to a success at or after the
 * last check is a warning left by a run that went fine (e.g. a UIDVALIDITY reset).
 */
export function mailboxStatusLines(
  s: Pick<MailboxStatus, 'lastCheckAt' | 'lastSuccessAt' | 'lastError' | 'lastNewCount'>,
  formatTime: (iso: string) => string,
  hints: {
    /** IMAP is saved but no start point is stored for that mailbox, so nothing is read. */
    needsStart?: boolean;
    /** No trusted Authentication-Results server is set. */
    trustsTopmost?: boolean;
  } = {},
): StatusLine[] {
  const extra: StatusLine[] = [];
  if (hints.needsStart) extra.push({ text: 'Choose where to start reading: save the incoming mail settings again.', tone: 'warning' });
  if (hints.trustsTopmost) {
    extra.push({ text: 'Staff senders are verified by the topmost Authentication-Results header (no trusted server set).', tone: 'neutral' });
  }
  return [...checkLines(s, formatTime), ...extra];
}

function checkLines(
  s: Pick<MailboxStatus, 'lastCheckAt' | 'lastSuccessAt' | 'lastError' | 'lastNewCount'>,
  formatTime: (iso: string) => string,
): StatusLine[] {
  if (!s.lastCheckAt) return [{ text: 'Not checked yet', tone: 'neutral' }];
  const checked = `Last check ${formatTime(s.lastCheckAt)}`;
  const failed = !!s.lastError && (!s.lastSuccessAt || Date.parse(s.lastSuccessAt) < Date.parse(s.lastCheckAt));
  if (failed) {
    const lines: StatusLine[] = [{ text: `${checked} · ${s.lastError}`, tone: 'error' }];
    if (s.lastSuccessAt) lines.push({ text: `Last successful check ${formatTime(s.lastSuccessAt)}`, tone: 'neutral' });
    return lines;
  }
  const lines: StatusLine[] = [{ text: `${checked} · ${s.lastNewCount ?? 0} new · OK`, tone: 'ok' }];
  if (s.lastError) lines.push({ text: s.lastError, tone: 'warning' });
  return lines;
}
