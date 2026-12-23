import { NextResponse } from 'next/server';
import { runMailboxCheck, type CheckTrigger } from '@/lib/email/inbound/imap-fetch';
import { isCronAuthorized } from '@/lib/cron-auth';

// imapflow needs net/tls, so this must stay on the Node.js runtime.
export const runtime = 'nodejs';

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
