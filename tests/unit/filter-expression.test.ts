import { describe, it, expect } from 'vitest';
import { rawFilterExpressionValues } from '@/lib/filters/filter-expression';

const FIELDS = [
  { name: 'status', operators: ['anyof'] },
  { name: 'type', operators: ['anyof', 'equal'] },
  { name: 'urgency', operators: ['anyof', 'equal'] },
  { name: 'agent', operators: ['equal'] },
  { name: 'email', operators: ['contains'] },
];

// #148: SurveyJS treats an expression with "or" as raw and reports no field
// conditions; the dashboard reads such expressions itself.
describe('rawFilterExpressionValues (#148)', () => {
  it('turns an "or" of equalities on one field into anyof', () => {
    expect(rawFilterExpressionValues(
      "{status} anyof ['open'] and ({type} = 'issue' or {type} = 'question')",
      FIELDS,
    )).toEqual({ status: ['open'], type: ['issue', 'question'] });
  });

  it('merges anyof alternatives and drops repeated values', () => {
    expect(rawFilterExpressionValues(
      "({urgency} anyof ['high', 'critical'] or {urgency} = 'high' or {urgency} = 'medium')",
      FIELDS,
    )).toEqual({ urgency: ['high', 'critical', 'medium'] });
  });

  it('reads plain comparisons joined with "and"', () => {
    expect(rawFilterExpressionValues(
      "{agent} = 'a1' and {email} contains 'acme' and {type} anyof ['t1']",
      FIELDS,
    )).toEqual({ agent: 'a1', email: 'acme', type: ['t1'] });
    expect(rawFilterExpressionValues('', FIELDS)).toEqual({});
  });

  it('refuses what the dashboard cannot apply', () => {
    const refused = [
      "{type} = 'issue' or {urgency} = 'high'", // "or" across fields
      "({agent} = 'a1' or {agent} = 'a2')", // several values for a single-value field
      "{type} = 'issue' and {type} = 'question'", // same field twice
      "{urgency} notequal 'low'", // operator the dashboard does not apply
      "({type} = 'issue' or {type} notequal 'question')",
      "{unknown} = 'x'",
      '!({type} = \'issue\')',
      "{type} = {urgency}",
      'not a valid expression ((',
    ];
    for (const expression of refused) {
      expect(rawFilterExpressionValues(expression, FIELDS), expression).toBeNull();
    }
  });
});
