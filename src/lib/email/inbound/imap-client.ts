import { ImapFlow } from 'imapflow';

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

async function connectRaw(login: ImapLogin): Promise<{ client: ImapFlow; delimiter: string }> {
  const client = new ImapFlow({
    host: login.host,
    port: login.port,
    secure: login.tls && login.port === 993,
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

export async function testImap(
  login: ImapLogin,
  folders: { folder: string; processed: string; skipped: string },
): Promise<{ ok: true; messages: number; missingFolders: string[] } | { ok: false; error: string }> {
  let raw: { client: ImapFlow; delimiter: string } | null = null;
  try {
    raw = await connectRaw(login);
    const { client, delimiter } = raw;
    const box = await client.mailboxOpen(toServerPath(folders.folder, delimiter));
    const missingFolders: string[] = [];
    for (const f of [folders.processed, folders.skipped]) {
      try {
        await client.status(toServerPath(f, delimiter), { messages: true });
      } catch {
        missingFolders.push(f);
      }
    }
    return { ok: true, messages: Number(box.exists), missingFolders };
  } catch (err) {
    return { ok: false, error: humanError(err).message };
  } finally {
    if (raw) await raw.client.logout().catch(() => {});
  }
}
