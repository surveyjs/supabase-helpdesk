import { vi, describe, it, expect, beforeEach } from 'vitest';
import { fakeSupabase, hasEq, opArgs, type FakeQuery, type FakeResult } from '../helpers/fake-supabase';

vi.mock('@/lib/supabase/server', () => ({ createServiceRoleClient: vi.fn() }));
vi.mock('@/lib/runtime-config', () => ({ runtimeConfig: () => ({ appUrl: 'https://help.example' }) }));
vi.mock('@/lib/email/send', async (orig) => ({
  ...(await orig<typeof import('@/lib/email/send')>()),
  sendEmail: vi.fn().mockResolvedValue(false),
}));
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
import { normalizeMessageId } from '@/lib/utils/email-parser';

const AGENT = { id: 'a1', role: 'agent', is_blocked: false, display_name: 'Ann', email: 'ann@x.test' };
const OTHER_TICKET = (id: number, over = {}) => ({
  id, slug: 's', status: 'open', creator_id: 'someone-else', duplicate_of_id: null,
  assigned_agent_id: null, title: 'T', is_private: true, ...over,
});
const OUR_ID = '<ticket-5.0123456789abcdef@help.example>';

const payload = (over: Partial<InboundEmailPayload> = {}): InboundEmailPayload => ({
  from: 'ann@x.test',
  subject: 'Re: Printer',
  text: 'Reply body',
  ...over,
});

type Opts = { profile?: object; tickets?: Record<number, object>; refs?: unknown[] };

function useDb(opts: Opts = {}) {
  const tickets = opts.tickets ?? {};
  const fake = fakeSupabase((q: FakeQuery): FakeResult => {
    if (q.table === 'app_settings' && hasEq(q, 'key', 'inbound_email_mode')) return { data: { value: 'webhook' } };
    if (q.table === 'profiles') return { data: opts.profile ?? AGENT };
    if (q.table === 'email_config') return { data: { sender_email: 'Help@Help.Example' } };
    if (q.table === 'ticket_email_references') return { data: opts.refs ?? [] };
    if (q.table === 'tickets' && !opArgs(q, 'insert') && !opArgs(q, 'update')) {
      const idOp = q.ops.find((o) => o.name === 'eq' && o.args[0] === 'id');
      if (idOp) return { data: tickets[idOp.args[1] as number] ?? null };
    }
    if (q.table === 'tickets' && opArgs(q, 'insert')) return { data: { id: 900, slug: 'new' } };
    if (q.table === 'posts' && opArgs(q, 'insert')) return { data: { id: 'p1' } };
    if (q.table === 'ticket_types') return { data: { id: 1 } };
    return { data: null, count: 0 };
  });
  vi.mocked(createServiceRoleClient).mockReturnValue(fake.client as never);
  return fake.queries;
}

const postInserts = (qs: FakeQuery[]) => qs.filter((q) => q.table === 'posts' && opArgs(q, 'insert'));
const ticketInserts = (qs: FakeQuery[]) => qs.filter((q) => q.table === 'tickets' && opArgs(q, 'insert'));
const postedOn = (qs: FakeQuery[]) => (opArgs(postInserts(qs)[0], 'insert')![0] as { ticket_id: number }).ticket_id;

beforeEach(() => vi.clearAllMocks());

describe('staff rights need a verified sender', () => {
  const subj = { subject: 'Re: [Ticket #5] x' };

  it("unverified agent mail cannot reply to someone else's private ticket", async () => {
    const qs = useDb({ tickets: { 5: OTHER_TICKET(5) } });
    expect(await processInboundEmail(payload({ ...subj, senderVerified: false }))).toEqual({ success: true });
    expect(postInserts(qs)).toHaveLength(0);
  });

  it('verified agent mail replies as an agent', async () => {
    const qs = useDb({ tickets: { 5: OTHER_TICKET(5) } });
    await processInboundEmail(payload({ ...subj, senderVerified: true }));
    expect(postedOn(qs)).toBe(5);
  });

  it('webhook mail (senderVerified undefined) keeps agent rights', async () => {
    const qs = useDb({ tickets: { 5: OTHER_TICKET(5) } });
    await processInboundEmail(payload(subj));
    expect(postedOn(qs)).toBe(5);
  });
});

describe('threading by headers', () => {
  it('matches a reply by our Message-ID in In-Reply-To when the subject has no prefix', async () => {
    const qs = useDb({ tickets: { 5: OTHER_TICKET(5) } });
    await processInboundEmail(payload({ inReplyTo: OUR_ID }));
    expect(postedOn(qs)).toBe(5);
    expect(ticketInserts(qs)).toHaveLength(0);
  });

  it('ignores our Message-ID pattern from a foreign domain', async () => {
    const qs = useDb({ tickets: { 5: OTHER_TICKET(5) } });
    await processInboundEmail(payload({ inReplyTo: '<ticket-5.0123456789abcdef@evil.example>' }));
    expect(ticketInserts(qs)).toHaveLength(1);
    expect(postInserts(qs).every((q) => (opArgs(q, 'insert')![0] as { is_original?: boolean }).is_original)).toBe(true);
  });

  it('matches a reply by an imported AnswerDesk Message-ID in References', async () => {
    const qs = useDb({
      tickets: { 77: OTHER_TICKET(77) },
      refs: [{ message_id: 'abc@ad', ticket_id: 77 }],
    });
    await processInboundEmail(payload({ references: ['<Other@x>', '<ABC@ad>'] }));
    expect(postedOn(qs)).toBe(77);
    const lookup = qs.find((q) => q.table === 'ticket_email_references')!;
    expect(opArgs(lookup, 'in')).toEqual(['message_id', ['abc@ad', 'other@x']]);
  });

  it('subject prefix wins over headers', async () => {
    const qs = useDb({ tickets: { 5: OTHER_TICKET(5), 9: OTHER_TICKET(9) } });
    await processInboundEmail(payload({ subject: 'Re: [Ticket #9] x', inReplyTo: OUR_ID }));
    expect(postedOn(qs)).toBe(9);
  });

  it('header match to a deleted ticket opens a new ticket', async () => {
    const qs = useDb({ tickets: {} });
    await processInboundEmail(payload({ inReplyTo: OUR_ID }));
    expect(ticketInserts(qs)).toHaveLength(1);
  });
});

describe('normalizeMessageId', () => {
  it('strips brackets and lower-cases', () => {
    expect(normalizeMessageId('  <AbC@Ad.Example> ')).toBe('abc@ad.example');
    expect(normalizeMessageId('x@y')).toBe('x@y');
  });
});
