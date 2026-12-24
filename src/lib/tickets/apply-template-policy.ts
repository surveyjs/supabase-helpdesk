import type { SurveyJsonDefinition } from '@/lib/constants/survey-ui-config';
import type { TicketDetailFieldPolicy } from './ticket-detail-policy';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type Choice = { value: string; text: string };

export type TicketDetailChoiceMap = {
  type_id?: Choice[];
  category_id?: Choice[];
  assigned_agent_id?: Choice[];
  tag_ids?: Choice[];
};

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Recursively trim hidden questions and flag read-only ones according to
 * the supplied policy. Elements without a `name` are passed through.
 */
function applyToElements(
  elements: unknown[],
  policy: TicketDetailFieldPolicy,
): unknown[] {
  const next: unknown[] = [];
  for (const el of elements) {
    if (!isRecord(el)) continue;
    if (Array.isArray(el.elements)) {
      el.elements = applyToElements(el.elements as unknown[], policy);
    }
    if (typeof el.name === 'string') {
      const rule = policy[el.name];
      if (rule && rule.visible === false) continue;
      if (rule && rule.editable === false) {
        el.readOnly = true;
      }
    }
    next.push(el);
  }
  return next;
}

export function applyTemplatePolicy(
  template: SurveyJsonDefinition,
  policy: TicketDetailFieldPolicy,
): SurveyJsonDefinition {
  const cloned = deepClone(template);
  const pages = (cloned as { pages?: unknown[] }).pages;
  if (Array.isArray(pages)) {
    for (const page of pages) {
      if (!isRecord(page)) continue;
      if (Array.isArray(page.elements)) {
        page.elements = applyToElements(page.elements as unknown[], policy);
      }
    }
  }
  // Top-level elements (rare in our schemas, but support both)
  const topElements = (cloned as { elements?: unknown[] }).elements;
  if (Array.isArray(topElements)) {
    (cloned as { elements: unknown[] }).elements = applyToElements(topElements, policy);
  }
  return cloned;
}

/**
 * Lay out the standard fields in saved agent templates. Only move or pair
 * questions that share a panel, leaving custom groups intact.
 */
export function applyAgentSidebarLayout(template: SurveyJsonDefinition): void {
  function walk(node: unknown) {
    if (!isRecord(node)) return;
    if (Array.isArray(node.pages)) node.pages.forEach(walk);
    if (!Array.isArray(node.elements)) return;

    const elements = node.elements;
    const status = elements.find((element) => isRecord(element) && element.name === 'status');
    const assigneeIndex = elements.findIndex((element) => isRecord(element) && element.name === 'assigned_agent_id');
    if (status && assigneeIndex !== -1) {
      const [assignee] = elements.splice(assigneeIndex, 1);
      const insertAt = elements.indexOf(status) + 1;
      const next = elements[insertAt];
      assignee.startWithNewLine = true;
      if (isRecord(next) && next.startWithNewLine === false) next.startWithNewLine = true;
      elements.splice(insertAt, 0, assignee);
    }
    for (const [firstName, secondName] of [['urgency', 'severity'], ['type_id', 'category_id']]) {
      const firstIndex = elements.findIndex((element) => isRecord(element) && element.name === firstName);
      const secondIndex = elements.findIndex((element) => isRecord(element) && element.name === secondName);
      const pair = firstIndex >= 0 && secondIndex === firstIndex + 1;
      if (firstIndex >= 0) elements[firstIndex].startWithNewLine = true;
      if (secondIndex >= 0) elements[secondIndex].startWithNewLine = !pair;
      if (pair) {
        elements[firstIndex].minWidth = '10.5rem';
        elements[secondIndex].minWidth = '10.5rem';
        const next = elements[secondIndex + 1];
        if (isRecord(next)) next.startWithNewLine = true;
      }
    }

    elements.forEach(walk);
  }

  walk(template);
}

/**
 * Inject runtime choices for dynamic dropdowns/tagboxes after trimming.
 * Mutates and returns the template.
 */
export function injectTemplateChoices(
  template: SurveyJsonDefinition,
  choices: TicketDetailChoiceMap,
): SurveyJsonDefinition {
  function walk(node: unknown) {
    if (!isRecord(node)) return;
    if (typeof node.name === 'string' && choices[node.name as keyof TicketDetailChoiceMap]) {
      node.choices = choices[node.name as keyof TicketDetailChoiceMap]!;
    }
    if (Array.isArray(node.elements)) node.elements.forEach(walk);
    if (Array.isArray(node.pages)) node.pages.forEach(walk);
  }
  walk(template);
  return template;
}

/**
 * True when `template` contains a question called `name` that is not hidden
 * by `visible: false` on itself or on an enclosing panel/page. Conditional
 * visibility (`visibleIf`) counts as visible.
 */
export function hasVisibleQuestion(template: unknown, name: string): boolean {
  function walk(node: unknown): boolean {
    if (!isRecord(node) || node.visible === false) return false;
    if (node.name === name && typeof node.type === 'string') return true;
    const children = [
      ...(Array.isArray(node.pages) ? node.pages : []),
      ...(Array.isArray(node.elements) ? node.elements : []),
    ];
    return children.some(walk);
  }
  return walk(template);
}
