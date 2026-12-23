import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { WATCH, startInboundWatcher } from './inbound-watcher.mjs';

const cfg = (over = {}) => ({
  active: true, host: 'imap.example.com', port: 993, tls: true, username: 'u',
  password: 'sup3r-secret', folder: 'INBOX', fingerprint: 'fp1', ...over,
});

class FakeConn extends EventEmitter {
  closed = false;
  async close() { this.closed = true; }
}

function setup(initial: Record<string, unknown> = cfg()) {
  let config = initial;
  const conns: FakeConn[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return new Response('{}', { status: 200 });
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
    for (let i = 0; i < 5; i++) { t.conns[0].emit('exists', {}); await vi.advanceTimersByTimeAsync(300); }
    expect(pushes(t.fetchImpl)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(WATCH.debounceMs);
    const p = pushes(t.fetchImpl);
    expect(p).toHaveLength(1);
    expect(p[0][0]).toBe('http://app:3001/api/cron/inbound-email?trigger=push');
    expect(p[0][1]).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer s3' } });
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

  it('never logs the password', async () => {
    const t = setup();
    t.connect.mockReset().mockRejectedValue(new Error('auth failed for sup3r-secret'));
    await vi.advanceTimersByTimeAsync(WATCH.backoffStartMs * 2);
    await t.watcher.stop();
    expect(t.logs.length).toBeGreaterThan(0);
    expect(t.logs.join('\n')).not.toContain('sup3r-secret');
  });
});
