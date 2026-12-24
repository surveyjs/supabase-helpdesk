import { vi, describe, it, expect, beforeEach } from 'vitest';
import { fakeSupabase, hasEq, opArgs, type FakeQuery, type FakeResult } from '../helpers/fake-supabase';

vi.mock('@/lib/supabase/server', () => ({ createServiceRoleClient: vi.fn() }));
vi.mock('@/lib/runtime-config', () => ({ runtimeConfig: () => ({ appUrl: 'https://help.example' }) }));
vi.mock('@/lib/email/send', () => ({ sendEmail: vi.fn().mockResolvedValue(false) }));
vi.mock('@/lib/email/notify', () => ({ notifyTicketRecipients: vi.fn(), notifyAgent: vi.fn() }));
vi.mock('@/lib/utils/sla', () => ({
  initializeSlaTimer: vi.fn(),
  stopFirstResponseTimer: vi.fn(),
  resumeSlaTimer: vi.fn(),
}));
vi.mock('@/lib/spam-screen', () => ({ screenNewTicket: vi.fn() }));
vi.mock('@/lib/utils/csat', () => ({ cancelCsatSurvey: vi.fn() }));

import { createServiceRoleClient } from '@/lib/supabase/server';
import { processInboundEmail, type InboundEmailPayload } from '@/lib/actions/inbound-email';

const AGENT = { id: 'a1', role: 'agent', is_blocked: false, display_name: 'Ann', email: 'ann@x.test' };
const payload = (over: Partial<InboundEmailPayload> = {}): InboundEmailPayload => ({
  from: 'ann@x.test',
  subject: 'Printer on fire',
  text: 'Help',
  messageId: '<m1@x.test>',
  ...over,
});

/** Inbound mode webhook (default); `respond` answers everything else. */
function useDb(respond: (q: FakeQuery) => FakeResult, mode = 'webhook') {
  const fake = fakeSupabase((q) => {
    if (q.table === 'app_settings' && hasEq(q, 'key', 'inbound_email_mode')) return { data: { value: mode } };
    return respond(q);
  });
  vi.mocked(createServiceRoleClient).mockReturnValue(fake.client as never);
  return fake.queries;
}

const claims = (queries: FakeQuery[], op: 'insert' | 'delete') =>
  queries.filter((q) => q.table === 'inbound_email_messages' && opArgs(q, op));

beforeEach(() => vi.clearAllMocks());

describe('processInboundEmail: Message-ID claim', () => {
  it('discards silently when the mode is off', async () => {
    const queries = useDb(() => ({ data: null }), 'off');
    expect(await processInboundEmail(payload())).toEqual({ success: true });
    expect(claims(queries, 'insert')).toHaveLength(0);
  });

  it('releases the claim when processing fails, so a retry is processed', async () => {
    const queries = useDb((q) => {
      if (q.table === 'profiles') return { data: AGENT };
      if (q.table === 'ticket_types') return { data: null }; // fails: no ticket types
      return { data: null };
    });

    expect(await processInboundEmail(payload())).toMatchObject({ success: false });

    expect(opArgs(claims(queries, 'insert')[0], 'insert')).toEqual([{ message_id: '<m1@x.test>' }]);
    const release = claims(queries, 'delete');
    expect(release).toHaveLength(1);
    expect(hasEq(release[0], 'message_id', '<m1@x.test>')).toBe(true);
  });

  it('releases the claim when processing throws', async () => {
    const queries = useDb((q) => {
      if (q.table === 'profiles') throw new Error('connection reset');
      return { data: null };
    });

    expect(await processInboundEmail(payload())).toMatchObject({ success: false });
    expect(claims(queries, 'delete')).toHaveLength(1);
  });

  it('skips a message whose Message-ID is already claimed', async () => {
    const queries = useDb((q) => {
      if (q.table === 'inbound_email_messages') return { error: { code: '23505', message: 'duplicate key' } };
      return { data: null };
    });

    expect(await processInboundEmail(payload())).toEqual({ success: true });
    expect(queries.some((q) => q.table === 'profiles')).toBe(false);
    expect(claims(queries, 'delete')).toHaveLength(0);
  });

  it('fails (for a retry) when the claim itself cannot be stored', async () => {
    const queries = useDb((q) => {
      if (q.table === 'inbound_email_messages') return { error: { code: '57P01', message: 'terminating' } };
      return { data: null };
    });

    expect(await processInboundEmail(payload())).toMatchObject({ success: false });
    expect(queries.some((q) => q.table === 'profiles')).toBe(false);
    expect(claims(queries, 'delete')).toHaveLength(0); // nothing was claimed
  });

  it('keeps the claim for an outcome that must not be retried (unknown sender)', async () => {
    const queries = useDb(() => ({ data: null, count: 0 }));

    expect(await processInboundEmail(payload({ from: 'stranger@x.test' }))).toEqual({ success: true });
    expect(claims(queries, 'insert')).toHaveLength(1);
    expect(claims(queries, 'delete')).toHaveLength(0);
  });

  it('works without a Message-ID', async () => {
    const queries = useDb((q) => {
      if (q.table === 'profiles') return { data: AGENT };
      return { data: null };
    });

    expect(await processInboundEmail(payload({ messageId: '' }))).toMatchObject({ success: false });
    expect(queries.some((q) => q.table === 'inbound_email_messages')).toBe(false);
  });
});
