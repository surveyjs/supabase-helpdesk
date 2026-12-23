import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const runMailboxCheck = vi.fn();
const getIncomingMailSettings = vi.fn();
const getSecret = vi.fn();
vi.mock('@/lib/email/inbound/imap-fetch', () => ({ runMailboxCheck: (...a: unknown[]) => runMailboxCheck(...a) }));
vi.mock('@/lib/email/settings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/email/settings')>('@/lib/email/settings');
  return { ...actual, getIncomingMailSettings: () => getIncomingMailSettings(), getSecret: (n: string) => getSecret(n) };
});

import { POST } from '@/app/api/cron/inbound-email/route';
import { GET } from '@/app/api/cron/inbound-email/watch-config/route';

const imap = (over = {}) => ({
  mode: 'imap', replyToAddress: '',
  imap: { host: 'imap.example.com', port: 993, tls: true, username: 'u', folder: 'INBOX',
    processedFolder: 'p', skippedFolder: 's', fetchMode: 'idle', pollSeconds: 60, ...over },
});
const auth = { Authorization: 'Bearer cron-secret' };
const post = (qs = '', headers: Record<string, string> = auth) =>
  POST(new Request(`http://app/api/cron/inbound-email${qs}`, { method: 'POST', headers }));
const get = (headers: Record<string, string> = auth) =>
  GET(new Request('http://app/api/cron/inbound-email/watch-config', { headers }));

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', 'cron-secret');
  runMailboxCheck.mockReset().mockResolvedValue({ status: 'skipped', reason: 'off' });
  getIncomingMailSettings.mockReset().mockResolvedValue(imap());
  getSecret.mockReset().mockResolvedValue('pw1');
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/cron/inbound-email', () => {
  it('401 without the cron secret', async () => {
    expect((await post('', {})).status).toBe(401);
    expect((await post('', { Authorization: 'Bearer nope' })).status).toBe(401);
    expect((await get({})).status).toBe(401);
    expect(runMailboxCheck).not.toHaveBeenCalled();
  });

  it('passes trigger=push and manual through, defaults to schedule', async () => {
    await post('?trigger=push');
    await post('?trigger=manual');
    await post('?trigger=bogus');
    await post();
    expect(runMailboxCheck.mock.calls.map((c) => c[0])).toEqual(['push', 'manual', 'schedule', 'schedule']);
  });

  it('responds 200 with the check result', async () => {
    runMailboxCheck.mockResolvedValue({ status: 'error', error: 'boom' });
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'error', error: 'boom' });
  });
});

describe('GET /api/cron/inbound-email/watch-config', () => {
  it('returns only active:false when not in idle mode', async () => {
    getIncomingMailSettings.mockResolvedValue(imap({ fetchMode: 'poll' }));
    const res = await get();
    expect(await res.json()).toEqual({ active: false });
    getIncomingMailSettings.mockResolvedValue({ ...imap(), mode: 'webhook' });
    expect(await (await get()).json()).toEqual({ active: false });
    getIncomingMailSettings.mockResolvedValue(imap({ host: '' }));
    expect(await (await get()).json()).toEqual({ active: false });
  });

  it('returns the connection config, uncached', async () => {
    const res = await get();
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toMatchObject({
      active: true, host: 'imap.example.com', port: 993, tls: true, username: 'u', password: 'pw1', folder: 'INBOX',
    });
  });

  it('fingerprint changes when the password changes', async () => {
    const a = (await (await get()).json()).fingerprint;
    getSecret.mockResolvedValue('pw2');
    const b = (await (await get()).json()).fingerprint;
    expect(a).toMatch(/^[0-9a-f]{64}:[0-9a-f]{8}$/);
    expect(b).not.toBe(a);
  });
});
