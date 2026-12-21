import { test, expect } from './fixtures';
import { loginViaForm } from '../helpers/auth';
import { createServiceRoleClient } from '../helpers/supabase';

const CAROL_ID = '00000000-0000-0000-0000-000000000016';
const ALICE_ID = '00000000-0000-0000-0000-000000000014';
const AGENT_ID = '00000000-0000-0000-0000-000000000012';
const SLUG = 'e2e-delete-own-comment';

// #141: in a public thread a user can delete the comment they wrote, until
// someone else replies to it.
test.describe('Delete own comment (#141)', () => {
  // One shared ticket: run in one worker so no other worker's cleanup removes it.
  test.describe.configure({ mode: 'serial' });
  let ticketUrl = '';

  async function cleanup(): Promise<void> {
    const admin = createServiceRoleClient();
    const { data } = await admin.from('tickets').select('id').eq('slug', SLUG);
    const ids = (data ?? []).map((t) => t.id);
    if (ids.length === 0) return;
    await admin.from('activity_log').delete().in('ticket_id', ids);
    await admin.from('posts').delete().in('ticket_id', ids);
    await admin.from('ticket_followers').delete().in('ticket_id', ids);
    await admin.from('tickets').delete().in('id', ids);
  }

  test.beforeAll(async () => {
    await cleanup();
    const admin = createServiceRoleClient();
    const { data: type } = await admin.from('ticket_types').select('id').eq('is_default', true).single();
    const { data: ticket, error } = await admin
      .from('tickets')
      .insert({ title: 'E2E Delete Own Comment', slug: SLUG, creator_id: CAROL_ID, type_id: type!.id, is_private: false })
      .select('id')
      .single();
    if (error) throw new Error(`insert ticket: ${error.message}`);
    const { data: original } = await admin
      .from('posts')
      .insert({ ticket_id: ticket!.id, author_id: CAROL_ID, body: 'How do I change settings?', is_original: true })
      .select('id')
      .single();
    const { data: answered } = await admin
      .from('posts')
      .insert({ ticket_id: ticket!.id, author_id: ALICE_ID, post_type: 'comment', parent_post_id: original!.id, body: 'Alice asks a follow-up' })
      .select('id')
      .single();
    await admin.from('posts').insert([
      { ticket_id: ticket!.id, author_id: AGENT_ID, post_type: 'comment', parent_comment_id: answered!.id, body: 'Agent answers Alice' },
      { ticket_id: ticket!.id, author_id: ALICE_ID, post_type: 'comment', parent_post_id: original!.id, body: 'Alice says thanks' },
    ]);
    ticketUrl = `/tickets/${ticket!.id}/${SLUG}`;
  });

  test.afterAll(cleanup);

  test('the author can delete their comment until someone replies to it', async ({ page }) => {
    await loginViaForm(page, 'alice@example.com');
    await page.goto(ticketUrl);

    const thanks = page.locator('[data-testid^="post-"]').filter({ hasText: 'Alice says thanks' }).last();
    const followUp = page.locator('[data-testid^="post-"]').filter({ hasText: 'Alice asks a follow-up' }).last();
    await expect(thanks).toBeVisible({ timeout: 15000 });
    await expect(followUp.getByTestId('delete-post-btn')).toHaveCount(0);

    await thanks.getByTestId('delete-post-btn').click();
    await expect(page.getByText('Alice says thanks')).toHaveCount(0, { timeout: 15000 });
    await expect(page.getByText('Alice asks a follow-up')).toBeVisible();
  });

  test("other users get no Delete on someone else's comment", async ({ page }) => {
    await loginViaForm(page, 'bob@example.com');
    await page.goto(ticketUrl);
    await expect(page.getByText('Alice asks a follow-up')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('delete-post-btn')).toHaveCount(0);
  });
});
