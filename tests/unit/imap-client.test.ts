import { vi, describe, it, expect, beforeEach, type Mock } from 'vitest';

/** The parts of the fake ImapFlow instance the tests look at. */
type FakeClient = {
  opts: Record<string, unknown>; mailboxCreate: Mock; messageMove: Mock; search: Mock; logout: Mock;
  mailboxOpen: Mock; fetchOne: Mock;
};

const fake = vi.hoisted(() => ({
  instances: [] as FakeClient[],
  connectError: null as Error | null,
  searchResult: [] as number[],
  mailboxes: new Set<string>(['INBOX']),
  createError: null as object | null,
  exists: 3,
  headers: null as Buffer | null,
  fetchOneError: null as Error | null,
}));

vi.mock('imapflow', () => {
  class ImapFlow {
    opts: Record<string, unknown>;
    connect = vi.fn(async () => {
      if (fake.connectError) throw fake.connectError;
    });
    list = vi.fn(async () => [{ path: 'INBOX', delimiter: '.' }]);
    mailboxOpen = vi.fn(async (path: string) => {
      if (!fake.mailboxes.has(path)) throw new Error('Mailbox not found: ' + path);
      return { uidValidity: BigInt(42), uidNext: 10, exists: fake.exists };
    });
    mailboxCreate = vi.fn(async () => {
      if (fake.createError) throw fake.createError;
    });
    messageMove = vi.fn(async () => ({}));
    search = vi.fn(async () => fake.searchResult);
    fetchOne = vi.fn(async (_seq: string, query: { headers?: unknown }) => {
      if (fake.fetchOneError) throw fake.fetchOneError;
      return query.headers ? { headers: fake.headers ?? Buffer.from('') } : { source: Buffer.from('raw') };
    });
    status = vi.fn(async (path: string) => {
      if (!fake.mailboxes.has(path)) throw new Error('nope');
      return {};
    });
    logout = vi.fn(async () => {});
    constructor(opts: Record<string, unknown>) {
      this.opts = opts;
      fake.instances.push(this);
    }
  }
  return { ImapFlow };
});

import { toServerPath, connectImap, testImap } from '@/lib/email/inbound/imap-client';

const login = { host: 'h', port: 993, tls: true, username: 'u', password: 'p' };

beforeEach(() => {
  fake.instances.length = 0;
  fake.connectError = null;
  fake.searchResult = [];
  fake.mailboxes = new Set(['INBOX']);
  fake.createError = null;
  fake.exists = 3;
  fake.headers = null;
  fake.fetchOneError = null;
});

describe('imap client adapter', () => {
  it('maps folder paths to the server delimiter and tolerates existing folders', async () => {
    expect(toServerPath('HelpDesk/Processed', '.')).toBe('HelpDesk.Processed');
    expect(toServerPath('HelpDesk/Processed', '/')).toBe('HelpDesk/Processed');

    fake.createError = { serverResponseCode: 'ALREADYEXISTS' };
    const c = await connectImap(login);
    await expect(c.moveTo(7, 'HelpDesk/Processed')).resolves.toBeUndefined();
    const inst = fake.instances[0];
    expect(inst.mailboxCreate).toHaveBeenCalledWith('HelpDesk.Processed');
    expect(inst.messageMove).toHaveBeenCalledWith(7, 'HelpDesk.Processed', { uid: true });
  });

  it('recognises an existing folder from the response text alone (GreenMail style)', async () => {
    fake.createError = { message: 'Command failed', responseText: 'CREATE failed. Mailbox HelpDesk.Processed already exists.' };
    const c = await connectImap(login);
    await expect(c.moveTo(7, 'HelpDesk/Processed')).resolves.toBeUndefined();
    expect(fake.instances[0].messageMove).toHaveBeenCalled();
  });

  it('opens with numeric uidValidity/uidNext', async () => {
    const c = await connectImap(login);
    expect(await c.open('INBOX')).toEqual({ uidValidity: 42, uidNext: 10 });
  });

  it('searchUids({fromUid}) filters out UIDs below n', async () => {
    fake.searchResult = [9, 12, 15];
    const c = await connectImap(login);
    expect(await c.searchUids({ fromUid: 12 })).toEqual([12, 15]);
    expect(fake.instances[0].search).toHaveBeenCalledWith({ uid: '12:*' }, { uid: true });
  });

  it('searchUids({since}) returns ascending uids', async () => {
    fake.searchResult = [5, 2, 9];
    const c = await connectImap(login);
    const since = new Date('2026-01-01');
    expect(await c.searchUids({ since })).toEqual([2, 5, 9]);
    expect(fake.instances[0].search).toHaveBeenCalledWith({ since }, { uid: true });
  });

  it('existingUids([]) makes no server call', async () => {
    const c = await connectImap(login);
    expect(await c.existingUids([])).toEqual([]);
    expect(fake.instances[0].search).not.toHaveBeenCalled();
  });

  it('existingUids returns the subset present', async () => {
    fake.searchResult = [3, 4, 99];
    const c = await connectImap(login);
    expect(await c.existingUids([4, 3, 5])).toEqual([3, 4]);
  });

  it('testImap reports ok with message count and missing folders', async () => {
    const r = await testImap(login, { folder: 'INBOX', processed: 'HelpDesk/Processed', skipped: 'HelpDesk/Skipped' });
    expect(r).toEqual({
      ok: true, messages: 3, missingFolders: ['HelpDesk/Processed', 'HelpDesk/Skipped'], newest: { authservId: null },
    });
    expect(fake.instances[0].logout).toHaveBeenCalled();
  });

  it('testImap reads the authserv-id of the newest message, read-only (R11)', async () => {
    fake.headers = Buffer.from(
      'Authentication-Results: (comment) MX.Example.com;\r\n dkim=pass header.d=x.com\r\n'
      + 'Authentication-Results: other.host; spf=pass\r\n\r\n',
    );
    const r = await testImap(login, { folder: 'INBOX', processed: 'INBOX', skipped: 'INBOX' });
    expect(r).toMatchObject({ ok: true, newest: { authservId: 'mx.example.com' } });
    const inst = fake.instances[0];
    expect(inst.mailboxOpen).toHaveBeenCalledWith('INBOX', { readOnly: true });
    expect(inst.fetchOne).toHaveBeenCalledWith('*', { headers: ['authentication-results'] });
  });

  it('testImap says the folder is empty instead of fetching', async () => {
    fake.exists = 0;
    const r = await testImap(login, { folder: 'INBOX', processed: 'INBOX', skipped: 'INBOX' });
    expect(r).toMatchObject({ ok: true, messages: 0, newest: { empty: true } });
    expect(fake.instances[0].fetchOne).not.toHaveBeenCalled();
  });

  it('testImap still succeeds when the newest message cannot be read', async () => {
    fake.fetchOneError = new Error('boom');
    const r = await testImap(login, { folder: 'INBOX', processed: 'INBOX', skipped: 'INBOX' });
    expect(r).toMatchObject({ ok: true, newest: { error: 'boom' } });
  });

  it('requires STARTTLS when TLS is on and the port is not 993, and disables it when TLS is off (I2)', async () => {
    await connectImap({ ...login, port: 993, tls: true });
    await connectImap({ ...login, port: 143, tls: true });
    await connectImap({ ...login, port: 143, tls: false });
    await testImap({ ...login, port: 143, tls: true }, { folder: 'INBOX', processed: 'INBOX', skipped: 'INBOX' });
    const [implicit, starttls, plain, tested] = fake.instances.map((i) => i.opts);
    expect(implicit).toMatchObject({ secure: true });
    expect(implicit.doSTARTTLS).toBeUndefined();
    expect(starttls).toMatchObject({ secure: false, doSTARTTLS: true });
    expect(plain).toMatchObject({ secure: false, doSTARTTLS: false });
    expect(tested).toMatchObject({ secure: false, doSTARTTLS: true });
  });

  it('testImap returns ok:false instead of throwing when connect rejects', async () => {
    fake.connectError = new Error('Invalid credentials');
    expect(await testImap(login, { folder: 'INBOX', processed: 'P', skipped: 'S' })).toEqual({
      ok: false,
      error: 'Invalid credentials',
    });
  });
});
