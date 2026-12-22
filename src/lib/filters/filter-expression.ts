import { toFilterTree, type FilterTreeNode } from 'survey-core';

/**
 * Reads a raw expression of the SurveyJS Filter control. When a filter
 * expression joins conditions with "or", the control treats it as raw and
 * getFieldCondition() returns nothing for any field, so the dashboard would
 * drop the whole filter and list every ticket (#148). SurveyJS exposes the
 * parsed expression through toFilterTree() for this case
 * (surveyjs/survey-library#12604).
 *
 * This accepts conditions joined with "and", where each one is either a
 * single comparison of a field with a value, or an "or" group of `=` /
 * `anyof` comparisons on the same field, which becomes `anyof` of all their
 * values:
 *
 *   {status} anyof ['open'] and ({type} = 'issue' or {type} = 'question')
 *   → { status: ['open'], type: ['issue', 'question'] }
 *
 * Returns null for anything the dashboard cannot apply (an "or" across
 * fields, "not", functions, the same field twice, a field not in `fields`,
 * several values for a field without the `anyof` operator).
 */
export function rawFilterExpressionValues(
  expression: string,
  fields: ReadonlyArray<{ name: string; operators: readonly string[] }>,
): Record<string, unknown> | null {
  if (!expression.trim()) return {};
  let root: FilterTreeNode | null;
  try {
    root = toFilterTree(expression);
  } catch {
    // toFilterTree() throws for an expression it cannot express as a tree.
    return null;
  }
  if (!root) return null;

  const values: Record<string, unknown> = {};
  for (const term of flatten(root, 'and')) {
    const condition = termCondition(term);
    if (!condition || condition.field in values) return null;
    const field = fields.find(({ name }) => name === condition.field);
    if (!field) return null;
    if (Array.isArray(condition.value) && !field.operators.includes('anyof')) return null;
    values[condition.field] = condition.value;
  }
  return values;
}

type FieldCondition = { field: string; value: unknown };

function flatten(node: FilterTreeNode, group: 'and' | 'or'): FilterTreeNode[] {
  if (group === 'and' && 'and' in node) return node.and.flatMap((child) => flatten(child, group));
  if (group === 'or' && 'or' in node) return node.or.flatMap((child) => flatten(child, group));
  return [node];
}

/** One comparison, or an "or" group of comparisons on one field. */
function termCondition(term: FilterTreeNode): FieldCondition | null {
  const alternatives = flatten(term, 'or');
  // The operators the dashboard's filter fields offer.
  if (alternatives.length === 1) return comparison(term, ['equal', 'anyof', 'contains']);

  let field: string | null = null;
  const anyOf: unknown[] = [];
  for (const alternative of alternatives) {
    const condition = comparison(alternative, ['equal', 'anyof']);
    if (!condition || (field !== null && condition.field !== field)) return null;
    field = condition.field;
    for (const value of Array.isArray(condition.value) ? condition.value : [condition.value]) {
      if (!anyOf.includes(value)) anyOf.push(value);
    }
  }
  return field === null ? null : { field, value: anyOf };
}

function comparison(node: FilterTreeNode, operators: string[]): FieldCondition | null {
  if (!('field' in node) || !operators.includes(node.op) || node.value === undefined) return null;
  return { field: node.field, value: node.value };
}
