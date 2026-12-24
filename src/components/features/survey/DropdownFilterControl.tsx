'use client';

import { useEffect, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { Model, type QuestionFilterModel } from 'survey-core';
import { toQuery } from '@/lib/utils/query-string';

const Survey = dynamic(() => import('survey-react-ui').then(({ Survey }) => Survey), { ssr: false });

type DropdownFilterField = {
  name: string;
  title: string;
  choices: { value: string; text: string }[];
};

export function DropdownFilterControl({ fields, searchParams, basePath, label }: {
  fields: DropdownFilterField[];
  searchParams: Record<string, string>;
  basePath: string;
  label: string;
}) {
  const router = useRouter();
  const fieldsKey = JSON.stringify(fields);
  const model = useMemo(() => {
    const dropdownFields = JSON.parse(fieldsKey) as DropdownFilterField[];
    return new Model({
      widthMode: 'responsive',
      showNavigationButtons: false,
      showCompletedPage: false,
      elements: [{
        type: 'filter',
        name: 'filters',
        titleLocation: 'hidden',
        showSearchBar: false,
        showPresets: false,
        showAllFiltersButton: false,
        fields: dropdownFields.map((field) => ({ ...field, fieldType: 'dropdown', operators: ['equal'] })),
      }],
    });
  }, [fieldsKey]);

  useEffect(() => {
    const filter = model.getQuestionByName('filters') as QuestionFilterModel;
    for (const { name } of filter.fields) {
      const current = searchParams[name];
      if (filter.getFieldCondition(name)?.value === current) continue;
      if (current) filter.setFieldCondition(name, 'equal', current);
      else filter.clearFieldCondition(name);
    }

    const onFilterChanged: Parameters<typeof model.onUIStateChanged.add>[0] = (_, event) => {
      if (event.element !== filter || event.changedProperty !== 'filter') return;

      const next = { ...searchParams };
      for (const { name } of filter.fields) {
        const value: unknown = filter.getFieldCondition(name)?.value;
        if (typeof value === 'string') next[name] = value;
        else delete next[name];
      }
      delete next.page;
      router.push(basePath + toQuery(next), { scroll: false });
    };

    model.onUIStateChanged.add(onFilterChanged);
    return () => model.onUIStateChanged.remove(onFilterChanged);
  }, [basePath, model, router, searchParams]);

  return (
    <div className="list-filter-control" aria-label={label} role="group">
      <Survey model={model} />
    </div>
  );
}
