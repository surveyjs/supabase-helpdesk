import { vi, describe, it, expect, beforeEach } from 'vitest';
import { fakeSupabase, hasEq, opArgs, type FakeQuery, type FakeResult } from '../helpers/fake-supabase';

vi.mock('@/lib/supabase/server', () => ({ createServiceRoleClient: vi.fn() }));
vi.mock('@/lib/runtime-config', () => ({ runtimeConfig: () => ({ appUrl: 'https://help.example' }) }));
vi.mock('@/lib/email/send', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/utils/csat', () => ({ createCsatToken: vi.fn().mockResolvedValue('tok') }));
vi.mock('@/lib/email/csat', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email/csat')>()),
  processPendingCsatSurveys: vi.fn(),
}));

import { createServiceRoleClient } from '@/lib/supabase/server';
import { sendEmail } from '@/lib/email/send';
import { absolutizeRootRelativeUrls, renderTemplate } from '@/lib/email/templates';
import { notifyAgent, ticketPlaceholders } from '@/lib/email/notify';
import { processPendingCsatSurveys } from '@/lib/email/csat';
import { POST as cronNotifications } from '@/app/api/cron/notifications/route';

function useDb(respond: (q: FakeQuery) => FakeResult) {
  const fake = fakeSupabase(respond);
  vi.mocked(createServiceRoleClient).mockReturnValue(fake.client as never);
  return fake.queries;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(sendEmail).mockResolvedValue(true);
});

describe('links in notification emails', () => {
  it('points root-relative links at the app, and leaves other URLs alone', () => {
    const html =
      '<a href="/tickets/3/redirect">a</a> <img src="/attachments/x.png"> ' +
      '<a href="https://other.example/x">b</a> <a href="//cdn.example/x">c</a> <a href="mailto:a@b.c">d</a>';
    expect(absolutizeRootRelativeUrls(html, 'https://help.example/')).toBe(
      '<a href="https://help.example/tickets/3/redirect">a</a> <img src="https://help.example/attachments/x.png"> ' +
        '<a href="https://other.example/x">b</a> <a href="//cdn.example/x">c</a> <a href="mailto:a@b.c">d</a>',
    );
  });

  it('the default templates link to the ticket by its absolute URL', async () => {
    useDb(() => ({ data: null })); // no template row: the default is used
    const placeholders = ticketPlaceholders({ id: 7, title: 'Login fails', slug: 'login-fails' });
    expect(placeholders.ticketUrl).toBe('https://help.example/tickets/7/login-fails');

    const { html } = await renderTemplate('new_post', placeholders);
    expect(html).toContain('<a href="https://help.example/tickets/7/login-fails">View ticket #7</a>');
  });

  it('a stored template with a root-relative link gets an absolute one', async () => {
    useDb(() => ({ data: { subject: 'S', body: 'See [#3](/tickets/3/redirect).' } }));
    const { html } = await renderTemplate('auto_reply_duplicate_ticket', {});
    expect(html).toContain('href="https://help.example/tickets/3/redirect"');
  });

  it('agent emails get the ticket title and link, not raw {{placeholders}}', async () => {
    useDb((q) => {
      if (q.table === 'profiles') return { data: { id: 'a1', email: 'agent@x.test', is_blocked: false } };
      if (q.table === 'tickets') return { data: { id: 7, title: 'Login fails', slug: 'login-fails' } };
      if (q.table === 'notification_templates') {
        return { data: { subject: 'Assigned: {{ticketTitle}}', body: 'Assigned to "{{ticketTitle}}".\n\n[View]({{ticketUrl}})' } };
      }
      return { data: null };
    });

    await notifyAgent('a1', 'agent_assigned_to_agent', 7, { agentName: 'Ann' });

    expect(sendEmail).toHaveBeenCalledTimes(1);
    const [to, subject, html] = vi.mocked(sendEmail).mock.calls[0];
    expect(to).toBe('agent@x.test');
    expect(subject).toBe('Assigned: Login fails');
    expect(html).toContain('Login fails');
    expect(html).toContain('href="https://help.example/tickets/7/login-fails"');
    expect(html).not.toContain('{{');
  });
});

describe('POST /api/cron/notifications', () => {
  const call = () =>
    cronNotifications(new Request('http://app/api/cron/notifications', {
      method: 'POST',
      headers: { Authorization: 'Bearer cron-secret' },
    }));

  beforeEach(() => vi.stubEnv('CRON_SECRET', 'cron-secret'));

  it('sends due CSAT surveys, also when the coalescing queue is empty', async () => {
    useDb(() => ({ data: [] }));
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ processed: 0 });
    expect(processPendingCsatSurveys).toHaveBeenCalledTimes(1);
  });

  it('still answers 200 when the CSAT step throws', async () => {
    useDb(() => ({ data: [] }));
    vi.mocked(processPendingCsatSurveys).mockRejectedValueOnce(new Error('db down'));
    expect((await call()).status).toBe(200);
  });
});

describe('processPendingCsatSurveys', () => {
  it('drops surveys more than CSAT_SEND_WINDOW_DAYS late, and mails the due ones', async () => {
    const actual = await vi.importActual<typeof import('@/lib/email/csat')>('@/lib/email/csat');
    const queries = useDb((q) => {
      if (q.table === 'app_settings') return { data: { value: 'true' } };
      if (q.table === 'csat_survey_schedule' && opArgs(q, 'select')) return { data: [{ id: 's1', ticket_id: 7 }] };
      if (q.table === 'csat_ratings') return { data: null };
      if (q.table === 'tickets') return { data: { id: 7, title: 'Login fails', creator_id: 'u1' } };
      if (q.table === 'profiles') return { data: { display_name: 'Una', email: 'una@x.test' } };
      if (q.table === 'notification_templates') return { data: { subject: 'Rate us', body: 'Rate: {{csatLink}}' } };
      return { data: null };
    });

    const before = Date.now();
    await actual.processPendingCsatSurveys();

    const drop = queries.find((q) => q.table === 'csat_survey_schedule' && opArgs(q, 'lt'));
    expect(opArgs(drop!, 'update')).toEqual([{ is_cancelled: true }]);
    const [column, cutoff] = opArgs(drop!, 'lt') as [string, string];
    expect(column).toBe('scheduled_at');
    const lateMs = before - Date.parse(cutoff);
    expect(lateMs).toBeGreaterThanOrEqual(actual.CSAT_SEND_WINDOW_DAYS * 86_400_000 - 1000);
    expect(lateMs).toBeLessThanOrEqual(actual.CSAT_SEND_WINDOW_DAYS * 86_400_000 + 1000);

    expect(sendEmail).toHaveBeenCalledWith('una@x.test', expect.any(String), expect.stringContaining('https://help.example/csat/tok'));
    const markSent = queries.find((q) => q.table === 'csat_survey_schedule' && hasEq(q, 'id', 's1'));
    expect(opArgs(markSent!, 'update')).toEqual([{ is_sent: true }]);
  });
});
