import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getIncomingMailSettings, getSecret, mailboxFingerprint } from '@/lib/email/settings';
import { isCronAuthorized } from '@/lib/cron-auth';

export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * What the IDLE watcher (docker/scheduler.mjs) should hold open: the mailbox login,
 * or just { active: false }. Contains the password, so it is cron-secret only and uncached.
 */
export async function GET(request: Request) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE });
  }
  const { mode, imap } = await getIncomingMailSettings();
  if (mode !== 'imap' || imap.fetchMode !== 'idle' || !imap.host) {
    return NextResponse.json({ active: false }, { headers: NO_STORE });
  }
  const password = (await getSecret('imap_password')) ?? '';
  const fingerprint = `${mailboxFingerprint(imap)}:${createHash('sha256').update(password).digest('hex').slice(0, 8)}`;
  return NextResponse.json({
    active: true, host: imap.host, port: imap.port, tls: imap.tls,
    username: imap.username, password, folder: imap.folder, fingerprint,
  }, { headers: NO_STORE });
}
