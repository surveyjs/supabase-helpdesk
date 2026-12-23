import { describe, expect, it, vi } from 'vitest';
import { fakeSupabase } from '../helpers/fake-supabase';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServiceRoleClient: vi.fn(), createServerClient: vi.fn() }));
vi.mock('@/lib/actions/_admin-helpers', () => ({
  requireAdminRole: vi.fn(async () => ({ supabase: {}, profile: { id: 'admin-1', role: 'admin' } })),
  logAudit: vi.fn(),
}));
const setSecret = vi.fn();
vi.mock('@/lib/email/settings', async (orig) => ({
  ...(await orig<typeof import('@/lib/email/settings')>()),
  setSecret: (...a: unknown[]) => setSecret(...a),
}));

import { createServiceRoleClient } from '@/lib/supabase/server';
import { updateEmailConfig } from '@/lib/actions/admin';

describe('updateEmailConfig', () => {
  it('logs a failed Vault write without the password (H4)', async () => {
    const fake = fakeSupabase(() => ({ data: { id: 1 } }));
    vi.mocked(createServiceRoleClient).mockReturnValue(fake.client as never);
    setSecret.mockRejectedValue(new Error('Vault write of smtp_password failed: permission denied'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    const f = new FormData();
    for (const [k, v] of Object.entries({
      smtp_host: 'smtp.x.test', smtp_port: '587', smtp_username: 'u', smtp_password: 'hunter2-secret',
      sender_email: 'noreply@x.test', sender_name: 'HD',
    })) f.set(k, v);
    expect(await updateEmailConfig(f)).toEqual({ message: 'Failed to save email config.' });

    expect(error).toHaveBeenCalled();
    const logged = error.mock.calls.flat().map(String).join(' ');
    expect(logged).toContain('permission denied');
    expect(logged).not.toContain('hunter2-secret');
    error.mockRestore();
  });
});
