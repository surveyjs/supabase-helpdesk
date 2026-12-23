import { describe, it, expect, vi } from 'vitest';
import { JOBS, dueJobs, runJob } from './scheduler.mjs';

describe('dueJobs', () => {
  it('runs every job on the first tick', () => {
    expect(dueJobs(0, new Map()).map((j) => j.path)).toEqual([
      '/api/cron/notifications', '/api/cron/sla', '/api/cron/inbound-email',
    ]);
  });

  it('runs notifications every 60 s, SLA checks every 300 s and the inbound mailbox every 10 s', () => {
    const last = new Map([['/api/cron/notifications', 0], ['/api/cron/sla', 0], ['/api/cron/inbound-email', 0]]);
    expect(dueJobs(9_000, last)).toEqual([]);
    expect(dueJobs(10_000, last).map((j) => j.path)).toEqual(['/api/cron/inbound-email']);
    expect(dueJobs(60_000, last).map((j) => j.path)).toEqual(['/api/cron/notifications', '/api/cron/inbound-email']);
    expect(dueJobs(300_000, last).map((j) => j.path)).toEqual([
      '/api/cron/notifications', '/api/cron/sla', '/api/cron/inbound-email',
    ]);
  });
});

describe('runJob', () => {
  it('POSTs with the cron secret and reports the status', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
    expect(await runJob(JOBS[0], { baseUrl: 'http://app:3001', secret: 's3', fetchImpl })).toBe('/api/cron/notifications -> HTTP 200');
    expect(fetchImpl).toHaveBeenCalledWith('http://app:3001/api/cron/notifications', expect.objectContaining({
      method: 'POST', headers: { Authorization: 'Bearer s3' },
    }));
  });

  it('returns null (nothing to log) for a 200 whose body says the job was skipped (H8)', async () => {
    const ok = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
    const inbound = JOBS.find((j) => j.path === '/api/cron/inbound-email')!;
    for (const reason of ['not_due', 'off', 'busy']) {
      expect(await runJob(inbound, { baseUrl: 'http://app:3001', secret: 's3', fetchImpl: ok({ status: 'skipped', reason }) })).toBeNull();
    }
    expect(await runJob(inbound, { baseUrl: 'http://app:3001', secret: 's3', fetchImpl: ok({ status: 'ok', processed: 2 }) }))
      .toBe('/api/cron/inbound-email -> HTTP 200 {"status":"ok","processed":2}');
    expect(await runJob(inbound, { baseUrl: 'http://app:3001', secret: 's3', fetchImpl: ok({ status: 'error', error: 'boom' }) }))
      .toBe('/api/cron/inbound-email -> HTTP 200 {"status":"error","error":"boom"}');
    const fail = vi.fn(async () => new Response(JSON.stringify({ status: 'skipped' }), { status: 500 }));
    expect(await runJob(inbound, { baseUrl: 'http://app:3001', secret: 's3', fetchImpl: fail }))
      .toBe('/api/cron/inbound-email -> HTTP 500 {"status":"skipped"}');
  });

  it('never throws: a network error becomes a log line', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('connect ECONNREFUSED'); });
    expect(await runJob(JOBS[1], { baseUrl: 'http://app:3001', secret: 's3', fetchImpl }))
      .toBe('/api/cron/sla failed: connect ECONNREFUSED');
  });
});
