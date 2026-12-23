import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

const flow = vi.hoisted(() => ({ instances: [] as { opts: Record<string, unknown>; mailboxOpen: ReturnType<typeof vi.fn> }[] }));
vi.mock('imapflow', () => {
  class ImapFlow {
    opts: Record<string, unknown>;
    on = vi.fn();
    connect = vi.fn(async () => {});
    list = vi.fn(async () => [{ path: 'INBOX', delimiter: '.' }]);
    mailboxOpen = vi.fn(async () => ({}));
    logout = vi.fn(async () => {});
    close = vi.fn();
    constructor(opts: Record<string, unknown>) {
      this.opts = opts;
      flow.instances.push(this);
    }
  }
  return { ImapFlow };
});

import { WATCH, imapConnect, startInboundWatcher, toServerPath } from './inbound-watcher.mjs';

const cfg = (over = {}) => ({
  active: true, host: 'imap.example.com', port: 993, tls: true, username: 'u',
  password: 'sup3r-secret', folder: 'INBOX', fingerprint: 'fp1', ...over,
});

class FakeConn extends EventEmitter {
  closed = false;
  async close() { this.closed = true; }
}

function setup(initial: Record<string, unknown> = cfg(), pushBodies: object[] = []) {
  let config = initial;
  const conns: FakeConn[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return new Response(JSON.stringify(pushBodies.shift() ?? {}), { status: 200 });
    return new Response(JSON.stringify(config), { status: 200 });
  });
  const connect = vi.fn(async () => { const c = new FakeConn(); conns.push(c); return c; });
  const logs: string[] = [];
  const watcher = startInboundWatcher({
    baseUrl: 'http://app:3001', secret: 's3', fetchImpl: fetchImpl as unknown as typeof fetch,
    connect, log: (m: string) => logs.push(m),
  });
  return { watcher, conns, fetchImpl, connect, logs, setConfig: (c: Record<string, unknown>) => { config = c; } };
}

const pushes = (f: ReturnType<typeof vi.fn>) => f.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST');

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('inbound watcher', () => {
  it('connects when config is active and stays idle otherwise', async () => {
    const idle = setup({ active: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(idle.connect).not.toHaveBeenCalled();
    await idle.watcher.stop();

    const on = setup();
    await vi.advanceTimersByTimeAsync(0);
    expect(on.connect).toHaveBeenCalledTimes(1);
    expect(on.connect).toHaveBeenCalledWith(expect.objectContaining({ host: 'imap.example.com', folder: 'INBOX' }));
    expect(on.fetchImpl).toHaveBeenCalledWith('http://app:3001/api/cron/inbound-email/watch-config',
      expect.objectContaining({ headers: { Authorization: 'Bearer s3' } }));
    await on.watcher.stop();
  });

  it('debounces exists events into one push POST', async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(0);
    const afterConnect = pushes(t.fetchImpl).length; // the push on connect (I5a)
    for (let i = 0; i < 5; i++) { t.conns[0].emit('exists', {}); await vi.advanceTimersByTimeAsync(300); }
    expect(pushes(t.fetchImpl)).toHaveLength(afterConnect);
    await vi.advanceTimersByTimeAsync(WATCH.debounceMs);
    const p = pushes(t.fetchImpl);
    expect(p).toHaveLength(afterConnect + 1);
    expect(p[afterConnect][0]).toBe('http://app:3001/api/cron/inbound-email?trigger=push');
    expect(p[afterConnect][1]).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer s3' } });
    await t.watcher.stop();
  });

  it('pushes once after every successful (re)connect (I5a)', async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes(t.fetchImpl)).toHaveLength(1);
    expect(pushes(t.fetchImpl)[0][0]).toBe('http://app:3001/api/cron/inbound-email?trigger=push');

    t.conns[0].emit('close');
    await vi.advanceTimersByTimeAsync(WATCH.backoffStartMs);
    expect(t.connect).toHaveBeenCalledTimes(2);
    // The push timer set by the reconnect (fake timers run a 0 ms timer set during a tick 1 ms later).
    await vi.advanceTimersByTimeAsync(1);
    expect(pushes(t.fetchImpl)).toHaveLength(2);

    // A failed connect does not push.
    t.connect.mockRejectedValueOnce(new Error('refused'));
    t.conns[1].emit('close');
    await vi.advanceTimersByTimeAsync(WATCH.backoffStartMs * 2);
    expect(t.connect).toHaveBeenCalledTimes(3);
    expect(pushes(t.fetchImpl)).toHaveLength(2);
    await t.watcher.stop();
  });

  it('re-pushes after 5 s when the check was busy, at most twice (I5b)', async () => {
    const busy = { status: 'skipped', reason: 'busy' };
    const t = setup(cfg(), [busy, busy, busy, busy]);
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes(t.fetchImpl)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(WATCH.busyRetryMs - 1);
    expect(pushes(t.fetchImpl)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(pushes(t.fetchImpl)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(WATCH.busyRetryMs);
    expect(pushes(t.fetchImpl)).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(WATCH.busyRetryMs * 3);
    expect(pushes(t.fetchImpl)).toHaveLength(3);
    await t.watcher.stop();
  });

  it('does not re-push when the check ran', async () => {
    const t = setup(cfg(), [{ status: 'ok', processed: 1 }]);
    await vi.advanceTimersByTimeAsync(WATCH.busyRetryMs * 3);
    expect(pushes(t.fetchImpl)).toHaveLength(1);
    await t.watcher.stop();
  });

  it('reconnects when the fingerprint changes', async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(WATCH.configEveryMs);
    expect(t.connect).toHaveBeenCalledTimes(1);
    t.setConfig(cfg({ fingerprint: 'fp2' }));
    await vi.advanceTimersByTimeAsync(WATCH.configEveryMs);
    expect(t.conns[0].closed).toBe(true);
    expect(t.connect).toHaveBeenCalledTimes(2);
    await t.watcher.stop();
  });

  it('closes when config becomes inactive', async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(0);
    t.setConfig({ active: false });
    await vi.advanceTimersByTimeAsync(WATCH.configEveryMs);
    expect(t.conns[0].closed).toBe(true);
    await vi.advanceTimersByTimeAsync(WATCH.backoffMaxMs);
    expect(t.connect).toHaveBeenCalledTimes(1);
    await t.watcher.stop();
  });

  it('reconnects with backoff after the connection closes, and stop() closes it', async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(0);
    t.conns[0].emit('close');
    await vi.advanceTimersByTimeAsync(WATCH.backoffStartMs);
    expect(t.connect).toHaveBeenCalledTimes(2);
    await t.watcher.stop();
    expect(t.conns[1].closed).toBe(true);
    await vi.advanceTimersByTimeAsync(WATCH.backoffMaxMs);
    expect(t.connect).toHaveBeenCalledTimes(2);
  });

  it('backs off 5 s, 10 s, ... up to 300 s on connect failures', async () => {
    const t = setup();
    t.connect.mockReset().mockRejectedValue(new Error('refused'));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connect).toHaveBeenCalledTimes(1);
    let calls = 1;
    for (const wait of [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000]) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(t.connect).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1);
      calls++;
      expect(t.connect).toHaveBeenCalledTimes(calls);
    }
    await t.watcher.stop();
  });

  it('resets the backoff only after a connection stayed up for 60 s (H5)', async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(0);
    // A server that drops every connection at once: waits keep growing although each connect succeeds.
    let calls = 1;
    for (const wait of [5_000, 10_000, 20_000]) {
      t.conns[calls - 1].emit('close');
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(t.connect).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1);
      calls++;
      expect(t.connect).toHaveBeenCalledTimes(calls);
    }
    // This one stays up for a minute, so the next drop starts again at 5 s.
    await vi.advanceTimersByTimeAsync(WATCH.stableMs);
    t.conns[calls - 1].emit('close');
    await vi.advanceTimersByTimeAsync(WATCH.backoffStartMs);
    expect(t.connect).toHaveBeenCalledTimes(calls + 1);
    await t.watcher.stop();
  });

  it('never logs the password', async () => {
    const t = setup();
    t.connect.mockReset().mockRejectedValue(new Error('auth failed for sup3r-secret'));
    await vi.advanceTimersByTimeAsync(WATCH.backoffStartMs * 2);
    await t.watcher.stop();
    expect(t.logs.length).toBeGreaterThan(0);
    expect(t.logs.join('\n')).not.toContain('sup3r-secret');
  });
});

describe('imapConnect', () => {
  beforeEach(() => { flow.instances.length = 0; });

  it('opens the folder with the server delimiter (H6)', async () => {
    expect(toServerPath('Support/Inbox', '.')).toBe('Support.Inbox');
    expect(toServerPath('Support/Inbox', '/')).toBe('Support/Inbox');
    const c = await imapConnect(cfg({ folder: 'Support/Inbox' }));
    expect(flow.instances[0].mailboxOpen).toHaveBeenCalledWith('Support.Inbox');
    await c.close();
  });

  it('requires STARTTLS when TLS is on and the port is not 993, and disables it when TLS is off (I2)', async () => {
    await imapConnect(cfg({ port: 993, tls: true }));
    await imapConnect(cfg({ port: 143, tls: true }));
    await imapConnect(cfg({ port: 143, tls: false }));
    const [implicit, starttls, plain] = flow.instances.map((i) => i.opts);
    expect(implicit).toMatchObject({ secure: true });
    expect(implicit.doSTARTTLS).toBeUndefined();
    expect(starttls).toMatchObject({ secure: false, doSTARTTLS: true });
    expect(plain).toMatchObject({ secure: false, doSTARTTLS: false });
  });
});
