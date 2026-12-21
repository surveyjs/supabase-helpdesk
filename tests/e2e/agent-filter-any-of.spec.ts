import { test, expect } from './fixtures';
import { loginViaForm } from '../helpers/auth';
import { createServiceRoleClient } from '../helpers/supabase';

const AGENT_ID = '00000000-0000-0000-0000-000000000012';
const ALICE_ID = '00000000-0000-0000-0000-000000000014';
const MARK = `E2EAnyOf${Date.now()}`;

// #148: agents filter by several ticket types at once.
test.describe('Agent dashboard: several types (#148)', () => {
  test.describe.configure({ mode: 'serial' });
  const typeIds: Record<string, string> = {};

  test.beforeAll(async () => {
    const admin = createServiceRoleClient();
    const { data: types } = await admin.from('ticket_types').select('id, name').in('name', ['Issue', 'Question', 'Suggestion']);
    for (const t of types ?? []) typeIds[t.name] = t.id;
    const { error } = await admin.from('tickets').insert(
      ['Issue', 'Question', 'Suggestion'].map((name) => ({
        title: `${MARK} ${name}`,
        slug: `${MARK.toLowerCase()}-${name.toLowerCase()}`,
        creator_id: ALICE_ID,
        type_id: typeIds[name],
        status: 'open',
      })),
    );
    if (error) throw new Error(`insert tickets: ${error.message}`);
  });

  test.afterAll(async () => {
    const admin = createServiceRoleClient();
    await admin.from('tickets').delete().like('title', `${MARK}%`);
  });

  async function expectListed(page: import('@playwright/test').Page, shown: string[], hidden: string[]) {
    const table = page.getByTestId('agent-ticket-table');
    for (const name of shown) await expect(table.getByText(`${MARK} ${name}`)).toBeVisible({ timeout: 15000 });
    for (const name of hidden) await expect(table.getByText(`${MARK} ${name}`)).toHaveCount(0);
  }

  test('the Type quick filter accepts several types', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginViaForm(page, 'agent.smith@example.com');
    await page.goto(`/agent?q=${MARK}`);
    await expectListed(page, ['Issue', 'Question', 'Suggestion'], []);

    await page.getByTestId('filter-survey').getByRole('button', { name: /^Type/ }).click();
    const list = page.getByRole('listbox', { name: 'Type' });
    await list.getByRole('option', { name: 'Issue' }).click();
    await list.getByRole('option', { name: 'Question' }).click();
    await page.locator('.sd-filter-popup').getByRole('button', { name: 'Apply' }).click();

    await expect.poll(() => new URL(page.url()).searchParams.get('type')?.split(',').sort())
      .toEqual([typeIds.Issue, typeIds.Question].sort());
    await expectListed(page, ['Issue', 'Question'], ['Suggestion']);
  });

  test('a preset with "or" between types filters by those types', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginViaForm(page, 'agent.smith@example.com');
    await page.goto(`/agent?q=${MARK}`);
    await page.evaluate(({ agentId, issue, question }) => {
      localStorage.setItem(`helpdesk:agent-filter-presets:${agentId}`, JSON.stringify([{
        name: 'e2e-or',
        title: 'Issues or questions',
        expression: `{status} anyof ['open'] and ({type} = '${issue}' or {type} = '${question}')`,
      }]));
    }, { agentId: AGENT_ID, issue: typeIds.Issue, question: typeIds.Question });
    await page.reload();

    const filters = page.getByTestId('filter-survey');
    await filters.getByRole('button', { name: 'Filter Presets', exact: true }).click();
    await filters.getByText('Issues or questions', { exact: true }).click();

    await expect.poll(() => new URL(page.url()).searchParams.get('status')).toBe('open');
    expect(new URL(page.url()).searchParams.get('type')?.split(',').sort())
      .toEqual([typeIds.Issue, typeIds.Question].sort());
    await expectListed(page, ['Issue', 'Question'], ['Suggestion']);
    await expect(page.getByRole('alert').filter({ hasText: "can't be applied" })).toHaveCount(0);
  });
});
