import { describe, it, expect } from 'vitest';
import {
  filterIdValues,
  generateSqlFromJson,
  normalizeFilterData,
  urlParamsToData,
  dataToUrlParams,
} from '@/lib/filters/ticket-filter';
import { buildAgentFilterFields } from '@/lib/filters/ticket-filter-survey';

const ISSUE = '3bdccdb8-e7c8-4285-a6ca-32b460f1d884';
const QUESTION = '4c5c897c-d6ba-4776-8afb-bf4594d54dae';
const BILLING = '00000000-0000-0000-0000-000000000201';

// #148: Type and Category filters take several values ("Issue or Question").
describe('Type and Category filters with several values (#148)', () => {
  it('parses one id, a comma-separated list or an array, dropping non-ids and repeats', () => {
    expect(filterIdValues(ISSUE)).toEqual([ISSUE]);
    expect(filterIdValues(`${ISSUE},${QUESTION}`)).toEqual([ISSUE, QUESTION]);
    expect(filterIdValues([QUESTION, ISSUE, QUESTION])).toEqual([QUESTION, ISSUE]);
    expect(filterIdValues(["x' OR 1=1 --", ISSUE, 7])).toEqual([ISSUE]);
    expect(filterIdValues(undefined)).toEqual([]);
  });

  it('normalizes the Filter control array value to a comma-separated list', () => {
    expect(normalizeFilterData({ type: [ISSUE, QUESTION], category: [BILLING] })).toEqual({
      type: `${ISSUE},${QUESTION}`,
      category: BILLING,
    });
    expect(normalizeFilterData({ type: 'Issue' })).toEqual({});
  });

  it('round-trips through URL params', () => {
    const data = { type: `${ISSUE},${QUESTION}` };
    const params = Object.fromEntries(dataToUrlParams(data));
    expect(params).toEqual({ type: `${ISSUE},${QUESTION}` });
    expect(urlParamsToData(params)).toEqual(data);
    expect(urlParamsToData({ type: 'not-an-id' })).toEqual({});
  });

  it('generates IN for several values and = for one', () => {
    const sql = generateSqlFromJson({ status: ['open'], type: `${ISSUE},${QUESTION}`, category: BILLING });
    expect(sql).toContain(`type_id IN ('${ISSUE}', '${QUESTION}')`);
    expect(sql).toContain(`category_id = '${BILLING}'`);
  });

  it('lets the Filter control choose several types and categories', () => {
    const template = {
      pages: [{
        elements: [
          { type: 'dropdown', name: 'type', title: 'Type', choices: [] },
          { type: 'dropdown', name: 'category', title: 'Category', choices: [] },
          { type: 'dropdown', name: 'agent', title: 'Assigned Agent', choices: [] },
        ],
      }],
    };
    const fields = buildAgentFilterFields(
      { types: [{ id: ISSUE, name: 'Issue' }], categories: [], agents: [], teams: [], tags: [], tiers: [] },
      template,
    );
    const operators = Object.fromEntries(fields.map((f) => [f.name, f.operators]));
    expect(operators.type).toEqual(['anyof', 'equal']);
    expect(operators.category).toEqual(['anyof', 'equal']);
    expect(operators.agent).toEqual(['equal']);
  });
});
