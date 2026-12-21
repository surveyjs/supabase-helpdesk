import { ArrayOperand, BinaryOperand, Const, ConditionsParser, Variable, type Operand } from 'survey-core';

/**
 * Workaround for the SurveyJS Filter control (survey-core 3.4.0): when a
 * filter expression joins conditions with "or", the control treats it as a
 * raw expression and getFieldCondition() returns nothing for any field, so
 * the dashboard would drop the whole filter and list every ticket (#148).
 *
 * This reads the expression itself. It accepts conditions joined with "and",
 * where each one is either a single comparison of a field with a value, or an
 * "or" group of `=` / `anyof` comparisons on the same field, which becomes
 * `anyof` of all their values:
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
  let root: Operand | null;
  try {
    root = new ConditionsParser().parseExpression(expression);
  } catch {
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

function flatten(operand: Operand, conjunction: 'and' | 'or'): Operand[] {
  if (operand instanceof BinaryOperand && operand.isConjunction && operand.conjunction === conjunction) {
    return [...flatten(operand.leftOperand, conjunction), ...flatten(operand.rightOperand, conjunction)];
  }
  return [operand];
}

/** One comparison, or an "or" group of comparisons on one field. */
function termCondition(term: Operand): FieldCondition | null {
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

function comparison(operand: Operand, operators: string[]): FieldCondition | null {
  if (!(operand instanceof BinaryOperand) || operand.isConjunction || operand.isArithmetic) return null;
  if (!operators.includes(operand.operator)) return null;
  const left = operand.leftOperand as Operand | undefined;
  const right = operand.rightOperand as Operand | undefined;
  if (!(left instanceof Variable) || !right) return null;
  const value = constantValue(right);
  return value === undefined ? null : { field: left.variable, value };
}

function constantValue(operand: Operand): unknown {
  if (operand instanceof ArrayOperand) {
    const items = operand.values.map(constantValue);
    return items.includes(undefined) ? undefined : items;
  }
  if (operand instanceof Variable || !(operand instanceof Const)) return undefined;
  return operand.correctValue;
}
