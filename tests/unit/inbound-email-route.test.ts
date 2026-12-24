import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('@/lib/actions/inbound-email', () => ({ processInboundEmail: vi.fn() }));

vi.mock('@/lib/email/settings', () => ({ getInboundMode: vi.fn() }));

import { processInboundEmail } from '@/lib/actions/inbound-email';
import { getInboundMode } from '@/lib/email/settings';
import { POST } from '@/app/api/inbound-email/route';

const post = (body: string, contentType = 'application/json') =>
  POST(new Request('http://app/api/inbound-email', {
    method: 'POST',
    headers: { Authorization: 'Bearer hook-secret', 'Content-Type': contentType },
    body,
  }));

const email = JSON.stringify({ from: 'Ann <Ann@X.test>', subject: 'Hi', text: 'Hello', messageId: 'm1' });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('INBOUND_EMAIL_WEBHOOK_SECRET', 'hook-secret');
  vi.mocked(getInboundMode).mockResolvedValue('webhook');
});

// The status tells the provider whether to deliver the message again.
describe('POST /api/inbound-email', () => {
  it('200 when the email was processed', async () => {
    vi.mocked(processInboundEmail).mockResolvedValue({ success: true });
    expect((await post(email)).status).toBe(200);
    expect(processInboundEmail).toHaveBeenCalledWith(expect.objectContaining({ from: 'ann@x.test', messageId: 'm1' }));
  });

  it('500 when processing failed, so the provider retries', async () => {
    vi.mocked(processInboundEmail).mockResolvedValue({ success: false, error: 'Failed to create ticket' });
    const res = await post(email);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to create ticket' });
  });

  it('500 when processing throws', async () => {
    vi.mocked(processInboundEmail).mockRejectedValue(new Error('boom'));
    expect((await post(email)).status).toBe(500);
  });

  it('400 for a body that cannot be parsed (a retry would not help)', async () => {
    expect((await post('{not json')).status).toBe(400);
    expect(processInboundEmail).not.toHaveBeenCalled();
  });

  it('200 without processing when the sender is missing', async () => {
    expect((await post(JSON.stringify({ subject: 'Hi' }))).status).toBe(200);
    expect(processInboundEmail).not.toHaveBeenCalled();
  });

  it('401 for a wrong secret', async () => {
    const res = await POST(new Request('http://app/api/inbound-email', {
      method: 'POST',
      headers: { Authorization: 'Bearer nope', 'Content-Type': 'application/json' },
      body: email,
    }));
    expect(res.status).toBe(401);
  });

  it('answers 503 in imap mode without processing', async () => {
    vi.mocked(getInboundMode).mockResolvedValue('imap');
    const res = await post(email);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'Inbound mail is read from the mailbox' });
    expect(processInboundEmail).not.toHaveBeenCalled();
  });
});
