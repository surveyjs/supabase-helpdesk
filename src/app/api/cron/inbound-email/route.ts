import { NextResponse } from 'next/server';
import { runMailboxCheck, type CheckTrigger } from '@/lib/email/inbound/imap-fetch';

// imapflow needs net/tls, so this must stay on the Node.js runtime.
export const runtime = 'nodejs';

/** Same rule as /api/cron/notifications: CRON_SECRET, else the service role key. */
export function isCronAuthorized(request: Request): boolean {
  const expectedKey = process.env.CRON_SECRET ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  return !!expectedKey && request.headers.get('Authorization') === `Bearer ${expectedKey}`;
}

/**
 * Cron endpoint: one check of the built-in mailbox. Called every 10 s by the image's
 * `scheduler` command (the check itself decides whether it is due), and with
 * ?trigger=push by the IDLE watcher when new mail arrives. Always answers 200 with
 * the CheckResult so the scheduler logs it.
 */
export async function POST(request: Request) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const param = new URL(request.url).searchParams.get('trigger');
  const trigger: CheckTrigger = param === 'push' || param === 'manual' ? param : 'schedule';
  return NextResponse.json(await runMailboxCheck(trigger));
}
