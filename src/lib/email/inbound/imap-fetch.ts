import { randomUUID } from 'node:crypto';
import { simpleParser, type ParsedMail } from 'mailparser';
import { processInboundEmail, type InboundEmailPayload } from '@/lib/actions/inbound-email';
import { createServiceRoleClient } from '@/lib/supabase/server';
import {
  clampPollSeconds,
  getIncomingMailSettings,
  getSecret,
  IDLE_SAFETY_POLL_SECONDS,
  mailboxFingerprint,
  supportAddress,
  type IncomingMailSettings,
} from '@/lib/email/settings';
import { classifyInbound, type Classification } from './classify';
import { connectImap, type ImapLogin, type MailboxClient } from './imap-client';
import { supabaseMailboxStore, type MailboxStateStore } from './mailbox-state';
import { fallbackMessageId, headerView, toPayload } from './to-payload';

export type CheckTrigger = 'schedule' | 'push' | 'manual';
export type CheckResult =
  | { status: 'skipped'; reason: 'off' | 'not_due' | 'busy' | 'changed' | 'not_started' }
  | { status: 'ok'; baselined: boolean; processed: number; skipped: number; failed: number }
  | { status: 'error'; error: string };

export const MAX_PER_RUN = 50, LEASE_SECONDS = 120, RUN_BUDGET_MS = 40_000, MAX_ATTEMPTS = 3;

export type MailboxDeps = {
  settings(): Promise<IncomingMailSettings>; password(): Promise<string | null>;
  store: MailboxStateStore; connect(login: ImapLogin): Promise<MailboxClient>;
  parse(src: Buffer): Promise<ParsedMail>; process(p: InboundEmailPayload): Promise<{ success: boolean; error?: string }>;
  ownAddresses(): Promise<string[]>; now(): Date; leaseOwner: string;
};

const DAY_MS = 24 * 60 * 60 * 1000;

async function defaultOwnAddresses(): Promise<string[]> {
  const [settings, { data, error }] = await Promise.all([
    getIncomingMailSettings(),
    createServiceRoleClient().from('email_config').select('sender_email').limit(1).maybeSingle(),
  ]);
  // Without the sender address our own notifications could come back in as tickets: fail the run.
  if (error) throw new Error(`Failed to read the SMTP sender address: ${error.message}`);
  const sender = (data?.sender_email ?? '').trim();
  const list = [sender, supportAddress(settings, sender)].map((a) => a.trim().toLowerCase()).filter(Boolean);
  return [...new Set(list)];
}

function resolveDeps(o: Partial<MailboxDeps>): MailboxDeps {
  return {
    settings: o.settings ?? getIncomingMailSettings,
    password: o.password ?? (() => getSecret('imap_password')),
    store: o.store ?? supabaseMailboxStore(),
    connect: o.connect ?? connectImap,
    parse: o.parse ?? ((src) => simpleParser(src)),
    process: o.process ?? processInboundEmail,
    ownAddresses: o.ownAddresses ?? defaultOwnAddresses,
    now: o.now ?? (() => new Date()),
    leaseOwner: o.leaseOwner ?? randomUUID(),
  };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

/** Thrown inside the run when the settings changed under it; ends the run without recording. */
class SettingsChanged extends Error {}

// imapflow's codes (ImapFlowErrorCode in imapflow/dist/esm/errors.js) plus Node's socket codes.
// ETHROTTLE: imapflow already retried the server's rate limit; the next run tries again.
const CONNECTION_CODES = new Set([
  'NoConnection', 'EConnectionClosed', 'StateLogout', 'ClosedAfterConnectText', 'ClosedAfterConnectTLS',
  'NoMailboxSelected', 'ETHROTTLE', 'CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT',
  'ETIMEOUT', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE',
]);

/** imapflow rejects with these when the connection is gone; anything else is about the message. */
function isConnectionError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  if (typeof code === 'string' && CONNECTION_CODES.has(code)) return true;
  return /connection|socket/i.test(message(err));
}

/**
 * One mailbox check: lease, position, then up to MAX_PER_RUN messages in UID order.
 * Each message is processed first and filed (moved) after, so a crash in between
 * only causes a re-process, which processInboundEmail's Message-ID claim makes a no-op.
 */
export async function runMailboxCheck(trigger: CheckTrigger, overrides: Partial<MailboxDeps> = {}): Promise<CheckResult> {
  const deps = resolveDeps(overrides);
  const { store } = deps;
  const startedAt = deps.now().getTime();

  const settings = await deps.settings();
  if (settings.mode !== 'imap') return { status: 'skipped', reason: 'off' };

  if (trigger === 'schedule') {
    const { lastCheckAt } = await store.read();
    const interval = settings.imap.fetchMode === 'idle'
      ? IDLE_SAFETY_POLL_SECONDS
      : clampPollSeconds(settings.imap.pollSeconds);
    if (lastCheckAt && startedAt - lastCheckAt.getTime() < interval * 1000) {
      return { status: 'skipped', reason: 'not_due' };
    }
  }

  if (!(await store.tryLease(deps.leaseOwner, LEASE_SECONDS))) return { status: 'skipped', reason: 'busy' };

  let client: MailboxClient | null = null;
  let processed = 0, skipped = 0, failed = 0;
  try {
    const current = await deps.settings();
    if (current.mode !== 'imap') return { status: 'skipped', reason: 'changed' };
    const { imap } = current;
    const fp = mailboxFingerprint(imap);

    // The start choice belongs to the admin's save (saveIncomingMailSettings); the run never
    // writes it, so it cannot race with or pre-empt that choice. Until it is stored, nothing is read.
    const state = await store.read();
    if (state.fingerprint !== fp) return { status: 'skipped', reason: 'not_started' };

    const password = await deps.password();
    if (!password) throw new Error('The IMAP password is not set');
    const mailbox = await deps.connect({
      host: imap.host, port: imap.port, tls: imap.tls, username: imap.username, password,
    });
    client = mailbox;
    const { uidValidity, uidNext } = await mailbox.open(imap.folder);

    // --- Read position ---
    let nextUid: number;
    let warning: string | null = null;
    /** Position writes are tied to this run's mailbox; a change saved meanwhile ends the run. */
    const savePosition = async (next: number) => {
      if (!(await store.setPosition(fp, uidValidity, next))) throw new SettingsChanged();
    };
    const startSince = async (since: Date) => {
      const uids = await mailbox.searchUids({ since });
      const next = uids.length > 0 ? uids.reduce((a, b) => Math.min(a, b)) : uidNext;
      await savePosition(next);
      await store.dropFailuresExcept(uidValidity);
      return next;
    };
    if (state.uidValidity === null || state.nextUid === null) {
      if (state.startMode !== 'since' || !state.startSince) {
        await savePosition(uidNext);
        await store.dropFailuresExcept(uidValidity);
        await store.recordCheck({ at: deps.now(), ok: true, error: null, newCount: 0 });
        return { status: 'ok', baselined: true, processed: 0, skipped: 0, failed: 0 };
      }
      nextUid = await startSince(new Date(`${state.startSince}T00:00:00Z`));
    } else if (state.uidValidity !== uidValidity) {
      const since = new Date((state.lastSuccessAt ?? deps.now()).getTime() - DAY_MS);
      console.warn(
        `[inbound-mail] UIDVALIDITY of ${imap.folder} changed (${state.uidValidity} → ${uidValidity}); ` +
        `re-reading mail since ${since.toISOString()}`,
      );
      nextUid = await startSince(since);
      warning = `The server renumbered the mailbox (UIDVALIDITY changed); re-reading mail since ${since.toISOString().slice(0, 10)}.`;
    } else {
      nextUid = state.nextUid;
    }

    // --- Candidates: new mail plus failed messages still waiting for a retry ---
    const fresh = await mailbox.searchUids({ fromUid: nextUid });
    const failing = await store.failures(uidValidity);
    const failingUids = [...failing.keys()];
    const retry = failingUids.length > 0 ? await mailbox.existingUids(failingUids) : [];
    const stillThere = new Set(retry);
    for (const uid of failingUids) {
      if (!stillThere.has(uid)) await store.clearFailure(uidValidity, uid);
    }
    const candidates = [...new Set([...retry, ...fresh])].sort((a, b) => a - b).slice(0, MAX_PER_RUN);

    const own = candidates.length > 0 ? await deps.ownAddresses() : [];

    /** A message that could not be handled: retried next run, moved to Skipped at MAX_ATTEMPTS. */
    const messageFailed = async (uid: number, error: string) => {
      failed++;
      const attempts = await store.recordFailure(fp, uidValidity, uid, error);
      if (attempts === null) throw new SettingsChanged();
      if (attempts >= MAX_ATTEMPTS) {
        console.warn(`[inbound-mail] UID ${uid} failed ${attempts} times (${error}); moving it to ${imap.skippedFolder}`);
        await mailbox.moveTo(uid, imap.skippedFolder);
        await store.clearFailure(uidValidity, uid);
      }
    };
    const advance = async (uid: number) => {
      if (uid + 1 > nextUid) {
        nextUid = uid + 1;
        await savePosition(nextUid);
      }
    };

    for (const uid of candidates) {
      if (deps.now().getTime() - startedAt >= RUN_BUDGET_MS) break;

      // Fetch, parse and classify. A failure here is about this message (one broken
      // message must not block the rest) unless the connection itself is gone.
      let payload: InboundEmailPayload | null;
      let verdict: Classification = { action: 'skip', reason: 'no_sender' };
      try {
        const parsed = await deps.parse(await mailbox.fetchSource(uid));
        payload = toPayload(parsed, {
          fallbackMessageId: fallbackMessageId(uidValidity, uid), authservId: imap.authservId,
        });
        if (payload) {
          const headers = headerView(parsed);
          verdict = classifyInbound(
            { headers, from: payload.from, contentType: first(headers.get('content-type')) },
            { ownAddresses: own, authservId: imap.authservId },
          );
        }
      } catch (err) {
        if (isConnectionError(err)) throw err;
        await messageFailed(uid, message(err));
        await advance(uid);
        continue;
      }

      if (verdict.action === 'skip') {
        await mailbox.moveTo(uid, imap.skippedFolder);
        if (failing.has(uid)) await store.clearFailure(uidValidity, uid);
        skipped++;
      } else {
        const latest = await deps.settings();
        if (latest.mode !== 'imap' || mailboxFingerprint(latest.imap) !== fp) throw new SettingsChanged();

        let result: { success: boolean; error?: string };
        try {
          result = await deps.process(payload!);
        } catch (err) {
          result = { success: false, error: message(err) };
        }

        if (result.success) {
          await mailbox.moveTo(uid, imap.processedFolder);
          if (failing.has(uid)) await store.clearFailure(uidValidity, uid);
          processed++;
        } else {
          await messageFailed(uid, result.error || 'Processing failed');
        }
      }

      await advance(uid);
    }

    await store.recordCheck({ at: deps.now(), ok: true, error: warning, newCount: processed });
    return { status: 'ok', baselined: false, processed, skipped, failed };
  } catch (err) {
    if (err instanceof SettingsChanged) return { status: 'skipped', reason: 'changed' };
    const error = message(err);
    try {
      await store.recordCheck({ at: deps.now(), ok: false, error, newCount: processed });
    } catch (recordErr) {
      console.error('[inbound-mail] Could not record the failed check:', recordErr);
    }
    return { status: 'error', error };
  } finally {
    if (client) await client.close().catch(() => {});
    await store.releaseLease(deps.leaseOwner).catch((err) => {
      console.error('[inbound-mail] Could not release the mailbox lease:', err);
    });
  }
}
