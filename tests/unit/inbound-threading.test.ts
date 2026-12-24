import { vi, describe, it, expect, beforeEach } from 'vitest';
import { fakeSupabase, hasEq, opArgs, type FakeQuery, type FakeResult } from '../helpers/fake-supabase';

vi.mock('@/lib/supabase/server', () => ({ createServiceRoleClient: vi.fn() }));
vi.mock('@/lib/runtime-config', () => ({ runtimeConfig: () => ({ appUrl: 'https://help.example' }) }));
vi.mock('@/lib/email/send', async (orig) => ({
  ...(await orig<typeof import('@/lib/email/send')>()),
  sendEmail: vi.fn().mockResolvedValue(false),
}));
// Fire-and-forget helpers: the code calls .catch() on what they return.
vi.mock('@/lib/email/notify', () => ({ notifyTicketRecipients: vi.fn(async () => {}), notifyAgent: vi.fn(async () => {}) }));
vi.mock('@/lib/utils/sla', () => ({
  initializeSlaTimer: vi.fn(async () => {}),
  stopFirstResponseTimer: vi.fn(async () => {}),
  resumeSlaTimer: vi.fn(async () => {}),
}));
vi.mock('@/lib/spam-screen', () => ({ screenNewTicket: vi.fn(async () => ({ closedAsSpam: false })) }));
vi.mock('@/lib/utils/csat', () => ({ cancelCsatSurvey: vi.fn(async () => {}) }));

import { createServiceRoleClient } from '@/lib/supabase/server';
import { notifyAgent, notifyTicketRecipients } from '@/lib/email/notify';
import { initializeSlaTimer, resumeSlaTimer, stopFirstResponseTimer } from '@/lib/utils/sla';
import { screenNewTicket } from '@/lib/spam-screen';
import { processInboundEmail, type InboundEmailPayload } from '@/lib/actions/inbound-email';
import { normalizeMessageId } from '@/lib/utils/email-parser';

const AGENT = { id: 'a1', role: 'agent', is_blocked: false, display_name: 'Ann', email: 'ann@x.test' };
const CUSTOMER = { ...AGENT, id: 'u1', role: 'user' };
const OTHER_TICKET = (id: number, over = {}) => ({
  id, slug: 's', status: 'open', creator_id: 'someone-else', duplicate_of_id: null,
  assigned_agent_id: null, title: 'T', is_private: false, ...over,
});
const OUR_ID = '<ticket-5.0123456789abcdef@help.example>';

const payload = (over: Partial<InboundEmailPayload> = {}): InboundEmailPayload => ({
  from: 'ann@x.test',
  subject: 'Re: Printer',
  text: 'Reply body',
  ...over,
});

type Ref = { message_id: string; ticket_id: number };
type Opts = {
  mode?: 'webhook' | 'imap'; profile?: object; tickets?: Record<number, object>; refs?: Ref[];
  /** Tickets the sender created in the last 24 hours (the rate limit is 10). */
  recentTickets?: number;
  /** The sender follows the ticket. */
  followed?: boolean;
  errors?: { refs?: boolean; emailConfig?: boolean; tickets?: boolean };
};
const DB_ERROR = { message: 'db down', code: 'XX000' };

function useDb(opts: Opts = {}) {
  const tickets = opts.tickets ?? {};
  const refs = opts.refs ?? [];
  const fake = fakeSupabase((q: FakeQuery): FakeResult => {
    if (q.table === 'app_settings' && hasEq(q, 'key', 'inbound_email_mode')) return { data: { value: opts.mode ?? 'webhook' } };
    if (q.table === 'profiles') return { data: opts.profile ?? CUSTOMER };
    if (q.table === 'ticket_followers' && opArgs(q, 'select')) return { data: null, count: opts.followed ? 1 : 0 };
    if (q.table === 'email_config') {
      return opts.errors?.emailConfig ? { data: null, error: DB_ERROR } : { data: { sender_email: 'Help@Help.Example' } };
    }
    if (q.table === 'ticket_email_references') {
      if (opts.errors?.refs) return { data: null, error: DB_ERROR };
      const inOp = opArgs(q, 'in');
      if (inOp) return { data: refs.filter((r) => (inOp[1] as string[]).includes(r.message_id)) };
      const eqOp = q.ops.find((o) => o.name === 'eq' && o.args[0] === 'message_id');
      if (eqOp) return { data: refs.find((r) => r.message_id === eqOp.args[1]) ?? null };
      return { data: refs };
    }
    if (q.table === 'tickets' && !opArgs(q, 'insert') && !opArgs(q, 'update')) {
      if (opts.errors?.tickets) return { data: null, error: DB_ERROR };
      const idOp = q.ops.find((o) => o.name === 'eq' && o.args[0] === 'id');
      if (idOp) return { data: tickets[idOp.args[1] as number] ?? null };
      if (opArgs(q, 'gte')) return { data: null, count: opts.recentTickets ?? 0 };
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

// Owner decision 2026-12-23: incoming mail never gives agent rights, in webhook and IMAP mode alike.
// Owner decision 2026-12-23: incoming mail never gives agent rights, in webhook and IMAP mode alike.
// Mail from a staff address may reply only on a ticket that person opened; anything else becomes
// a new ticket, so a forged From can't put text under an agent's name on a customer's ticket.
describe.each(['webhook', 'imap'] as const)('email from staff (%s mode)', (mode) => {
  const subj = { subject: 'Re: [Ticket #5] x' };
  const useStaffDb = (o: Opts = {}) => useDb({ mode, profile: AGENT, ...o });
  const insertedPosts = (qs: FakeQuery[]) =>
    postInserts(qs).map((q) => opArgs(q, 'insert')![0] as { ticket_id: number; is_original?: boolean });
  const opensNewTicketInstead = (qs: FakeQuery[]) => {
    expect(ticketInserts(qs)).toHaveLength(1);
    expect(insertedPosts(qs).some((p) => p.ticket_id === 5)).toBe(false);
    expect(insertedPosts(qs).every((p) => p.is_original)).toBe(true);
  };

  it("an agent's reply to a customer's private ticket opens a new ticket instead", async () => {
    const qs = useStaffDb({ tickets: { 5: OTHER_TICKET(5, { is_private: true }) } });
    expect(await processInboundEmail(payload(subj))).toEqual({ success: true });
    opensNewTicketInstead(qs);
    expect(screenNewTicket).toHaveBeenCalledTimes(1);
  });

  it("an agent's reply to a customer's public ticket opens a new ticket instead", async () => {
    const qs = useStaffDb({ tickets: { 5: OTHER_TICKET(5, { is_private: false }) } });
    expect(await processInboundEmail(payload(subj))).toEqual({ success: true });
    opensNewTicketInstead(qs);
    expect(notifyAgent).not.toHaveBeenCalled();
  });

  it("an agent's reply to a ticket the agent follows opens a new ticket instead", async () => {
    const qs = useStaffDb({ tickets: { 5: OTHER_TICKET(5, { is_private: true }) }, followed: true });
    await processInboundEmail(payload(subj));
    opensNewTicketInstead(qs);
  });

  it("an admin's reply to a customer's ticket opens a new ticket too", async () => {
    const qs = useStaffDb({ profile: { ...AGENT, role: 'admin' }, tickets: { 5: OTHER_TICKET(5) } });
    await processInboundEmail(payload(subj));
    opensNewTicketInstead(qs);
  });

  it("an agent's reply on a ticket the agent created posts there as a customer: no SLA stop, the ticket reopens", async () => {
    const qs = useStaffDb({ tickets: { 5: OTHER_TICKET(5, { creator_id: AGENT.id, status: 'pending', assigned_agent_id: 'a2' }) } });
    expect(await processInboundEmail(payload(subj))).toEqual({ success: true });
    expect(postedOn(qs)).toBe(5);
    expect(ticketInserts(qs)).toHaveLength(0);
    expect(stopFirstResponseTimer).not.toHaveBeenCalled();
    const reopen = qs.find((q) => q.table === 'tickets' && opArgs(q, 'update'));
    expect(opArgs(reopen!, 'update')).toEqual([{ status: 'open' }]);
    expect(resumeSlaTimer).toHaveBeenCalledWith(5);
    expect(notifyAgent).toHaveBeenCalledWith('a2', 'user_reply_to_agent', 5, expect.anything());
    // Customer notifications: the sender is excluded, but not as the agent-reply actor.
    expect(vi.mocked(notifyTicketRecipients).mock.calls.every((c) => c.length === 4)).toBe(true);
  });

  it("an agent's reply on a private ticket the agent created posts there", async () => {
    const qs = useStaffDb({ tickets: { 5: OTHER_TICKET(5, { creator_id: AGENT.id, is_private: true }) } });
    expect(await processInboundEmail(payload(subj))).toEqual({ success: true });
    expect(postedOn(qs)).toBe(5);
    expect(ticketInserts(qs)).toHaveLength(0);
  });

  it("an agent's reply to their own ticket marked duplicate gets the customer's auto-reply instead of a post", async () => {
    const qs = useStaffDb({ tickets: { 5: OTHER_TICKET(5, { creator_id: AGENT.id, duplicate_of_id: 3 }) } });
    await processInboundEmail(payload(subj));
    expect(postInserts(qs)).toHaveLength(0);
    expect(ticketInserts(qs)).toHaveLength(0);
  });

  it("an agent's new ticket is spam-screened and gets an SLA timer", async () => {
    const qs = useStaffDb();
    await processInboundEmail(payload({ subject: 'Printer' }));
    expect(ticketInserts(qs)).toHaveLength(1);
    expect(screenNewTicket).toHaveBeenCalledWith(900, AGENT.id, expect.objectContaining({ email: AGENT.email }));
    expect(initializeSlaTimer).toHaveBeenCalledWith(900, 'medium');
  });

  it("an agent's new ticket is rate limited", async () => {
    const qs = useStaffDb({ recentTickets: 10 });
    expect(await processInboundEmail(payload({ subject: 'Printer' }))).toEqual({ success: true });
    expect(ticketInserts(qs)).toHaveLength(0);
  });

  it('a senderVerified flag from an older caller changes nothing', async () => {
    const qs = useStaffDb({ tickets: { 5: OTHER_TICKET(5) } });
    await processInboundEmail({ ...payload(subj), senderVerified: true } as InboundEmailPayload);
    opensNewTicketInstead(qs);
  });
});

describe.each(['webhook', 'imap'] as const)('email from customers keeps the current rules (%s mode)', (mode) => {
  const subj = { subject: 'Re: [Ticket #5] x' };

  it("a reply to someone else's public ticket posts there", async () => {
    const qs = useDb({ mode, tickets: { 5: OTHER_TICKET(5, { is_private: false }) } });
    await processInboundEmail(payload(subj));
    expect(postedOn(qs)).toBe(5);
    expect(ticketInserts(qs)).toHaveLength(0);
  });

  it('a reply to a followed private ticket posts there', async () => {
    const qs = useDb({ mode, tickets: { 5: OTHER_TICKET(5, { is_private: true }) }, followed: true });
    await processInboundEmail(payload(subj));
    expect(postedOn(qs)).toBe(5);
  });

  it("a reply to someone else's private ticket is discarded", async () => {
    const qs = useDb({ mode, tickets: { 5: OTHER_TICKET(5, { is_private: true }) } });
    expect(await processInboundEmail(payload(subj))).toEqual({ success: true });
    expect(postInserts(qs)).toHaveLength(0);
    expect(ticketInserts(qs)).toHaveLength(0);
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
    const lookup = qs.find((q) => q.table === 'ticket_email_references' && opArgs(q, 'in'))!;
    expect(opArgs(lookup, 'in')).toEqual(['message_id', ['abc@ad', 'other@x']]);
  });

  it('looks up normalised, de-duplicated ids: In-Reply-To plus the last 20 References (H2)', async () => {
    const qs = useDb({ tickets: {} });
    const references = Array.from({ length: 30 }, (_, i) => `<R${i}@x>`);
    await processInboundEmail(payload({ inReplyTo: '<R29@X>', references: [...references, '  ', '<r28@x>'] }));
    const lookup = qs.find((q) => q.table === 'ticket_email_references' && opArgs(q, 'in'))!;
    const ids = opArgs(lookup, 'in')![1] as string[];
    expect(ids[0]).toBe('r29@x');
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain('');
    expect(ids).toContain('r28@x');
    expect(ids).not.toContain('r8@x'); // older than the last 20 References
    expect(ids.length).toBeLessThanOrEqual(21);
  });

  it('drops ids that would break the PostgREST in() filter (H2)', async () => {
    const qs = useDb({ tickets: { 77: OTHER_TICKET(77) }, refs: [{ message_id: 'abc@ad', ticket_id: 77 }] });
    await processInboundEmail(payload({ references: ['<ABC@ad>', '<a"b@x>', '<a,b@x>', '<a\\b@x>'] }));
    const lookup = qs.find((q) => q.table === 'ticket_email_references' && opArgs(q, 'in'))!;
    expect(opArgs(lookup, 'in')).toEqual(['message_id', ['abc@ad']]);
    expect(postedOn(qs)).toBe(77);
  });

  it.each([
    ['the reference lookup', { refs: true }],
    ['the email_config read', { emailConfig: true }],
    ['the ticket existence check', { tickets: true }],
  ])('a database error in %s fails the message so it is retried (H2)', async (_name, errors) => {
    const qs = useDb({ tickets: { 5: OTHER_TICKET(5) }, errors });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await processInboundEmail(payload({ inReplyTo: OUR_ID, messageId: '<m1@x>' }));
    error.mockRestore();
    expect(r.success).toBe(false);
    expect(ticketInserts(qs)).toHaveLength(0);
    expect(postInserts(qs)).toHaveLength(0);
  });
});

describe('mail AnswerDesk already imported (I7)', () => {
  it('is accepted without a new ticket or post when its own Message-ID is a known reference', async () => {
    const qs = useDb({ refs: [{ message_id: 'orig@customer.example', ticket_id: 77 }] });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    expect(await processInboundEmail(payload({ subject: 'Printer', messageId: '<ORIG@customer.example>' })))
      .toEqual({ success: true });
    expect(info.mock.calls.join(' ')).toMatch(/already imported/);
    info.mockRestore();
    expect(ticketInserts(qs)).toHaveLength(0);
    expect(postInserts(qs)).toHaveLength(0);
  });

  it('other mail is processed as usual', async () => {
    const qs = useDb({ refs: [{ message_id: 'orig@customer.example', ticket_id: 77 }] });
    await processInboundEmail(payload({ subject: 'Printer', messageId: '<new@customer.example>' }));
    expect(ticketInserts(qs)).toHaveLength(1);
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
