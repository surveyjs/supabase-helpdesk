'use client';

import { useEffect, useEffectEvent, useMemo, useRef, useState, useTransition } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { Model, type QuestionFilterModel } from 'survey-core';
import { viewFilterParams } from './view-filter-params';
import { translateAiFilterPrompt } from '@/lib/actions/ai';
import {
  normalizeFilterData,
  isAllStatusSelected,
  dataToUrlParams,
  ticketUrgencyValues,
  filterIdValues,
  type TicketFilterData,
  type TicketFilterDefinition,
} from '@/lib/filters/ticket-filter';
import { rawFilterExpressionValues } from '@/lib/filters/filter-expression';
import {
  buildAgentFilterFields,
  getTemplateDefaultSort,
  type FilterOptions,
} from '@/lib/filters/ticket-filter-survey';
import type { SurveyJsonDefinition } from '@/lib/constants/survey-ui-config';

// The placeholder is as tall as the row of filter chips (SurveyJS small
// actions, 28.75px), so the ticket list does not move when the control mounts.
const Survey = dynamic(() => import('survey-react-ui').then((mod) => mod.Survey), {
  ssr: false,
  loading: () => <div aria-hidden="true" data-testid="views-filters-skeleton" className="h-[28.75px] rounded bg-gray-50 motion-safe:animate-pulse" />,
});

function getAgentPresets(agentId: string) {
  return [
    { name: 'builtin-my-open', title: 'My open tickets', expression: `{status} anyof ['open'] and {agent} = '${agentId}'` },
    { name: 'builtin-urgent', title: 'Urgent tickets', expression: "{status} anyof ['open'] and {urgency} anyof ['high', 'critical']" },
    { name: 'builtin-unassigned', title: 'Unassigned', expression: "{status} anyof ['open'] and {agent} = 'unassigned'" },
    { name: 'builtin-my-pending', title: 'My pending tickets', expression: `{status} anyof ['pending'] and {agent} = '${agentId}'` },
  ].map((preset) => ({ ...preset, allowEdit: false, allowDelete: false }));
}

function buildUrlForData(
  data: TicketFilterData,
  viewId: string | null,
  defaultSort: string | undefined,
  searchOverride: string | null = null,
): string {
  if (viewId) {
    const params = viewFilterParams(data, defaultSort);
    params.set('view', viewId);
    params.set('draft', '1');
    if (searchOverride !== null) params.set('q', searchOverride);
    return `/agent?${params}`;
  }
  // The template's default sort is implied by its absence, keeping URLs clean.
  const params = dataToUrlParams(data.sort === defaultSort ? { ...data, sort: undefined } : data);
  const qs = params.toString();
  return qs ? `/agent?${qs}` : '/agent';
}

type ViewsAndFiltersPanelProps = {
  agentId?: string;
  filterOptions: FilterOptions;
  template: SurveyJsonDefinition;
  activeViewId: string | null;
  initialData: TicketFilterData;
  activeDefinition: TicketFilterDefinition;
  aiFilterEnabled: boolean;
};

export function ViewsAndFiltersPanel(props: ViewsAndFiltersPanelProps) {
  const {
    agentId,
    filterOptions,
    template,
    activeViewId,
    initialData,
    activeDefinition,
    aiFilterEnabled,
  } = props;

  const router = useRouter();
  const searchParams = useSearchParams();
  const searchOverride = searchParams.get('q');
  const syncingModel = useRef(false);
  const [filtersPending, startFilterTransition] = useTransition();
  const [presetStorageError, setPresetStorageError] = useState(false);
  const [expressionError, setExpressionError] = useState(false);

  // AI mode state — respect the feature flag even for pre-existing AI saved views.
  const startsInAiMode = aiFilterEnabled && activeDefinition.type === 'ai';
  const [filterMode, setFilterMode] = useState<'standard' | 'ai'>(
    startsInAiMode ? 'ai' : 'standard',
  );
  const [aiPrompt, setAiPrompt] = useState(
    startsInAiMode ? (activeDefinition.prompt ?? '') : '',
  );
  const [aiChips, setAiChips] = useState<TicketFilterData | null>(
    startsInAiMode ? activeDefinition.data : null,
  );
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiPending, startAiTransition] = useTransition();

  const defaultSort = useMemo(() => getTemplateDefaultSort(template), [template]);

  // Keep the same SurveyJS model during the server round trip, so focus and
  // newer selections survive a results refresh.
  const schemaKey = JSON.stringify({
    fields: buildAgentFilterFields(filterOptions, template),
    activeViewId,
    agentId,
  });
  const serverDataKey = JSON.stringify({
    ...initialData,
    status: isAllStatusSelected(initialData.status) ? undefined : initialData.status,
    sort: initialData.sort === defaultSort ? undefined : initialData.sort,
  });
  const model = useMemo(() => {
    const { fields, agentId } = JSON.parse(schemaKey);
    return new Model({
      widthMode: 'responsive',
      showNavigationButtons: false,
      showCompletedPage: false,
      elements: [{
        type: 'filter',
        name: 'dashboardFilters',
        titleLocation: 'hidden',
        showSearchBar: false,
        showPresets: Boolean(agentId),
        allowAddPresets: Boolean(agentId),
        presets: agentId ? getAgentPresets(agentId) : [],
        fields,
      }],
    });
  }, [schemaKey]);
  const filter = model.getQuestionByName('dashboardFilters') as QuestionFilterModel;

  function applyFilters(data: TicketFilterData, queryOverride: string | null = searchOverride) {
    const href = buildUrlForData(data, activeViewId, defaultSort, queryOverride);
    startFilterTransition(() => router.replace(href, { scroll: false }));
  }

  /**
   * The filter's value per field. SurveyJS reports no field conditions for an
   * expression with "or", so such an expression is read here instead (#148).
   * Null when the dashboard cannot apply the expression.
   */
  function currentFieldValues(): Record<string, unknown> | null {
    if (filter.isRawExpression) return rawFilterExpressionValues(filter.filterExpression, filter.fields);
    const values: Record<string, unknown> = {};
    for (const { name } of filter.fields) values[name] = filter.getFieldCondition(name)?.value;
    return values;
  }

  const onFilterChanged = useEffectEvent(() => {
    if (syncingModel.current) return;
    const values = currentFieldValues();
    // Keep the current results rather than silently dropping the whole filter.
    setExpressionError(values === null);
    if (values === null) return;
    // Choosing an explicit preset wins over the previous custom range. Editing
    // either boundary without changing the preset starts a custom range.
    if (values.created === initialData.created && (
      (values.created_from && values.created_from !== initialData.created_from) ||
      (values.created_to && values.created_to !== initialData.created_to)
    )) {
      values.created = 'custom';
    }
    const data = normalizeFilterData({ ...values, q: initialData.q });
    applyFilters(data);
  });

  useEffect(() => {
    if (filtersPending) return;
    const data = JSON.parse(serverDataKey) as Record<string, unknown>;
    // Keep an expression with "or" as the user wrote it while it still
    // matches the results; setting field conditions would replace it.
    if (filter.isRawExpression) {
      const raw = rawFilterExpressionValues(filter.filterExpression, filter.fields);
      if (raw === null) return;
      const normalize = (values: Record<string, unknown>) =>
        JSON.stringify(normalizeFilterData({ ...values, q: undefined, sort: undefined }));
      if (normalize(raw) === normalize(data)) return;
    }
    syncingModel.current = true;
    try {
      for (const { name, operators } of filter.fields) {
        const value = data[name];
        const currentValue = filter.getFieldCondition(name)?.value;
        // Fields that take several values (#148) are stored comma-separated.
        const listValues = name === 'urgency'
          ? ticketUrgencyValues
          : name === 'type' || name === 'category' ? filterIdValues : null;
        if (listValues) {
          const values = listValues(value);
          if (values.join(',') === listValues(currentValue).join(',')) continue;
          if (values.length > 0) filter.setFieldCondition(name, 'anyof', values);
          else filter.clearFieldCondition(name);
          continue;
        }
        if (JSON.stringify(value) === JSON.stringify(currentValue)) continue;
        if (value) filter.setFieldCondition(name, operators[0], value);
        else filter.clearFieldCondition(name);
      }
    } finally {
      syncingModel.current = false;
    }
  }, [filter, serverDataKey, filtersPending]);

  useEffect(() => {
    const storageKey = agentId ? `helpdesk:agent-filter-presets:${agentId}` : null;
    if (storageKey) {
      try {
        const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
        if (Array.isArray(saved)) {
          for (const preset of saved) {
            if (preset && typeof preset.name === 'string' && typeof preset.title === 'string'
                && typeof preset.expression === 'string' && !filter.getPreset(preset.name)) {
              filter.addPreset(preset);
            }
          }
        }
      } catch {
        // An unavailable or invalid store must not prevent filtering.
      }
    }

    const serializePresets = () => JSON.stringify(filter.presets
      .filter((preset) => filter.isUserPreset(preset))
      .map(({ name, title, expression }) => ({ name, title, expression })));
    let lastSavedPresets = serializePresets();
    let lastExpression = filter.filterExpression;
    const handler: Parameters<typeof model.onUIStateChanged.add>[0] = (_, event) => {
      if (event.element !== filter || event.changedProperty !== 'filter') return;

      if (storageKey) {
        const presets = serializePresets();
        if (presets !== lastSavedPresets) {
          try {
            localStorage.setItem(storageKey, presets);
            lastSavedPresets = presets;
            setPresetStorageError(false);
          } catch {
            setPresetStorageError(true);
          }
        }
      }

      // Catalog changes alone (such as renaming a preset) should not reset pagination.
      const expression = filter.filterExpression;
      if (expression !== lastExpression) {
        lastExpression = expression;
        onFilterChanged();
      }
    };
    model.onUIStateChanged.add(handler);
    return () => { model.onUIStateChanged.remove(handler); };
  }, [agentId, filter, model]);

  function applyAiFilters() {
    const data = aiChips ?? {};
    applyFilters(data, data.q ?? searchOverride);
  }

  function handleAskAi() {
    setAiError(null);
    const fd = new FormData();
    fd.set('prompt', aiPrompt);
    startAiTransition(async () => {
      const result = await translateAiFilterPrompt(fd);
      if (result.error) {
        setAiError(result.error);
      } else {
        setAiChips(result.data);
      }
    });
  }

  function handleAiClear() {
    setAiChips(null);
    setAiPrompt('');
    setAiError(null);
  }

  const chipEntries = aiChips
    ? Object.entries(aiChips).filter(([, v]) => {
        if (v === undefined || v === null) return false;
        if (Array.isArray(v)) return v.length > 0;
        return String(v).length > 0;
      })
    : [];

  return (
    <div data-testid="views-and-filters-panel">
      {/* Filter Mode Toggle (only when AI filter is enabled) */}
      {aiFilterEnabled && (
        <div className="flex gap-1 mb-4" role="group" aria-label="Filter mode">
          <button
            type="button"
            aria-pressed={filterMode === 'standard'}
            onClick={() => setFilterMode('standard')}
            className={`text-sm px-3 py-1 rounded-l border ${
              filterMode === 'standard'
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
            }`}
          >
            Standard
          </button>
          <button
            type="button"
            aria-pressed={filterMode === 'ai'}
            onClick={() => setFilterMode('ai')}
            className={`text-sm px-3 py-1 rounded-r border-t border-b border-r ${
              filterMode === 'ai'
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
            }`}
          >
            ✨ AI
          </button>
        </div>
      )}

      {/* AI Filter Panel */}
      {filterMode === 'ai' && (
        <div className="space-y-3">
          <div className="flex flex-col gap-2">
            <textarea
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
              placeholder="Describe what you're looking for…"
              rows={3}
              className="w-full resize-none form-input"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleAskAi}
                disabled={aiPending || !aiPrompt.trim()}
                className="text-sm px-3 py-1.5 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 flex items-center gap-1.5"
              >
                {aiPending ? (
                  <>
                    <svg className="animate-spin h-3.5 w-3.5" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                    </svg>
                    Thinking…
                  </>
                ) : 'Ask AI ▶'}
              </button>
              <button
                type="button"
                onClick={handleAiClear}
                className="text-sm px-3 py-1.5 rounded border border-gray-300 text-gray-600 hover:bg-gray-50"
              >
                Clear
              </button>
              {aiChips && (
                <button
                  type="button"
                  onClick={applyAiFilters}
                  disabled={filtersPending}
                  className="text-sm px-3 py-1.5 rounded bg-green-600 text-white hover:bg-green-700 disabled:opacity-50"
                >
                  Apply
                </button>
              )}
            </div>
          </div>

          {aiError && (
            <p role="alert" className="text-sm text-red-600">
              {aiError}
            </p>
          )}

          {chipEntries.length > 0 && (
            <div aria-label="Generated filters" className="flex flex-wrap gap-1.5">
              {chipEntries.map(([k, v]) => (
                <span
                  key={k}
                  className="inline-flex items-center text-xs bg-blue-50 text-blue-700 border border-blue-200 rounded px-2 py-0.5"
                >
                  {k}: {Array.isArray(v) ? v.join(', ') : String(v)}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Standard filter survey (hidden in AI mode) */}
      <div
        className={filterMode === 'ai' ? 'hidden' : 'ticket-filter-control agent-ticket-filter-control'}
        data-testid="filter-survey"
      >
        {expressionError && (
          <p role="alert" className="mb-2 text-sm text-red-600">
            This filter can&apos;t be applied. Conditions joined with &ldquo;or&rdquo; must all be about
            one field, for example: Type is Issue or Type is Question.
          </p>
        )}
        {presetStorageError && (
          <p role="alert" className="mb-2 text-sm text-red-600">
            Could not save filter presets in this browser.
          </p>
        )}
        <Survey model={model} />
      </div>
    </div>
  );
}
