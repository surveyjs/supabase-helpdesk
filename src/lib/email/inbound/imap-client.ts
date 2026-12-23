import { ImapFlow } from 'imapflow';
import { authservIdOf } from './sender-auth';

export interface MailboxClient {
  open(folder: string): Promise<{ uidValidity: number; uidNext: number }>;
  searchUids(q: { fromUid: number } | { since: Date }): Promise<number[]>; // ascending
  existingUids(uids: number[]): Promise<number[]>;
  fetchSource(uid: number): Promise<Buffer>;
  moveTo(uid: number, folderPath: string): Promise<void>; // '/'-separated; creates missing folders
  close(): Promise<void>;
}

export type ImapLogin = { host: string; port: number; tls: boolean; username: string; password: string };

export function toServerPath(path: string, delimiter: string): string {
  return delimiter === '/' ? path : path.split('/').join(delimiter);
}

/** imapflow often throws a generic "Command failed"; surface the server's text instead. */
function humanError(err: unknown): Error {
  const e = err as {
    message?: string;
    responseText?: string;
    authenticationFailed?: boolean;
    code?: string;
  };
  let msg = e?.message || String(err);
  if (e?.authenticationFailed) {
    msg = `Authentication failed${e.responseText ? `: ${e.responseText}` : ''}`;
  } else if (e?.responseText && (!e.message || /command failed/i.test(e.message))) {
    msg = e.responseText;
  } else if (e?.code === 'ENOTFOUND') {
    msg = `Host not found: ${msg}`;
  }
  return new Error(msg);
}

function isAlreadyExists(err: unknown): boolean {
  // GreenMail sends no ALREADYEXISTS code and imapflow's message is just "Command failed";
  // the reason is only in responseText ("Mailbox X already exists").
  const e = err as { serverResponseCode?: string; message?: string; responseText?: string };
  return e?.serverResponseCode === 'ALREADYEXISTS'
    || /already ?exists/i.test(`${e?.message ?? ''} ${e?.responseText ?? ''}`);
}

/**
 * TLS settings for imapflow: implicit TLS on 993; on any other port "Use TLS" means STARTTLS
 * is required (imapflow's default would fall back to plain text if the server does not offer
 * it); TLS off never upgrades. Mirrored in src/lib/deploy/inbound-watcher.mjs.
 */
export function tlsOptions(login: Pick<ImapLogin, 'port' | 'tls'>): { secure: boolean; doSTARTTLS?: boolean } {
  if (!login.tls) return { secure: false, doSTARTTLS: false };
  if (login.port === 993) return { secure: true };
  return { secure: false, doSTARTTLS: true };
}

async function connectRaw(login: ImapLogin): Promise<{ client: ImapFlow; delimiter: string }> {
  const client = new ImapFlow({
    host: login.host,
    port: login.port,
    ...tlsOptions(login),
    auth: { user: login.username, pass: login.password },
    logger: false,
    socketTimeout: 30_000,
  });
  try {
    await client.connect();
  } catch (err) {
    throw humanError(err);
  }

  let delimiter = '/';
  try {
    const boxes = await client.list();
    delimiter = boxes.find((b) => b.delimiter)?.delimiter ?? '/';
  } catch (err) {
    await client.logout().catch(() => {});
    throw humanError(err);
  }

  return { client, delimiter };
}

export async function connectImap(login: ImapLogin): Promise<MailboxClient> {
  const { client, delimiter } = await connectRaw(login);
  return {
    async open(folder) {
      const box = await client.mailboxOpen(toServerPath(folder, delimiter));
      return { uidValidity: Number(box.uidValidity), uidNext: Number(box.uidNext) };
    },
    async searchUids(q) {
      if ('fromUid' in q) {
        // `UID n:*` always includes the highest existing UID, even when below n.
        const found = (await client.search({ uid: `${q.fromUid}:*` }, { uid: true })) || [];
        return found.filter((u) => u >= q.fromUid).sort((a, b) => a - b);
      }
      const found = (await client.search({ since: q.since }, { uid: true })) || [];
      return [...found].sort((a, b) => a - b);
    },
    async existingUids(uids) {
      if (uids.length === 0) return [];
      const found = (await client.search({ uid: uids.join(',') }, { uid: true })) || [];
      const wanted = new Set(uids);
      return found.filter((u) => wanted.has(u)).sort((a, b) => a - b);
    },
    async fetchSource(uid) {
      const msg = await client.fetchOne(uid, { source: true }, { uid: true });
      if (!msg || !msg.source) throw new Error(`Message UID ${uid} not found`);
      return msg.source;
    },
    async moveTo(uid, folderPath) {
      const path = toServerPath(folderPath, delimiter);
      try {
        await client.mailboxCreate(path);
      } catch (err) {
        if (!isAlreadyExists(err)) throw err;
      }
      await client.messageMove(uid, path, { uid: true });
    },
    async close() {
      await client.logout().catch(() => {});
    },
  };
}

/** What Test connection found on the newest message of the read folder. */
/** authservId: null = no Authentication-Results header; '' = a header that names no server. */
export type NewestMessageAuth = { empty: true } | { authservId: string | null } | { error: string };

/** Authentication-Results values from a raw header block (unfolded, top to bottom). */
function authResultsHeaders(raw: Buffer | undefined): string[] {
  const text = (raw ?? Buffer.alloc(0)).toString('utf8').replace(/\r?\n[ \t]+/g, ' ');
  return text.split(/\r?\n/)
    .map((line) => /^authentication-results\s*:(.*)$/i.exec(line)?.[1]?.trim())
    .filter((v): v is string => !!v);
}

export async function testImap(
  login: ImapLogin,
  folders: { folder: string; processed: string; skipped: string },
): Promise<
  | { ok: true; messages: number; missingFolders: string[]; newest: NewestMessageAuth }
  | { ok: false; error: string }
> {
  let raw: { client: ImapFlow; delimiter: string } | null = null;
  try {
    raw = await connectRaw(login);
    const { client, delimiter } = raw;
    // Read-only (EXAMINE): Test connection never changes flags or the mailbox.
    const box = await client.mailboxOpen(toServerPath(folders.folder, delimiter), { readOnly: true });
    const missingFolders: string[] = [];
    for (const f of [folders.processed, folders.skipped]) {
      try {
        await client.status(toServerPath(f, delimiter), { messages: true });
      } catch {
        missingFolders.push(f);
      }
    }
    const messages = Number(box.exists);
    let newest: NewestMessageAuth;
    if (messages === 0) {
      newest = { empty: true };
    } else {
      try {
        const msg = await client.fetchOne('*', { headers: ['authentication-results'] });
        const values = authResultsHeaders(msg ? msg.headers : undefined);
        newest = { authservId: authservIdOf({ get: () => (values.length > 0 ? values : undefined) }) };
      } catch (err) {
        newest = { error: humanError(err).message };
      }
    }
    return { ok: true, messages, missingFolders, newest };
  } catch (err) {
    return { ok: false, error: humanError(err).message };
  } finally {
    if (raw) await raw.client.logout().catch(() => {});
  }
}
