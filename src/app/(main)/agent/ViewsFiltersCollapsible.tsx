'use client';

import { ViewsAndFiltersPanel } from './ViewsAndFiltersPanel';
import type { FilterOptions } from '@/lib/filters/ticket-filter-survey';
import type { SurveyJsonDefinition } from '@/lib/constants/survey-ui-config';
import type { TicketFilterData, TicketFilterDefinition } from '@/lib/filters/ticket-filter';

type Props = {
  filterOptions: FilterOptions;
  template: SurveyJsonDefinition;
  activeViewId: string | null;
  initialData: TicketFilterData;
  activeDefinition: TicketFilterDefinition;
  aiFilterEnabled: boolean;
  className?: string;
};

export function ViewsFiltersCollapsible({
  filterOptions,
  template,
  activeViewId,
  initialData,
  activeDefinition,
  aiFilterEnabled,
  className = '',
}: Props) {
  return (
    <section
      id="agent-filters-panel"
      className={`bg-white rounded-lg border border-gray-200 mb-4 ${className}`}
      data-testid="views-filters-section"
    >
      <h2 className="px-4 py-3 text-sm font-medium text-gray-700">Filters</h2>
      <div className="border-t border-gray-200 px-4 pb-4 pt-4">
        <ViewsAndFiltersPanel
          filterOptions={filterOptions}
          template={template}
          activeViewId={activeViewId}
          initialData={initialData}
          activeDefinition={activeDefinition}
          aiFilterEnabled={aiFilterEnabled}
        />
      </div>
    </section>
  );
}
