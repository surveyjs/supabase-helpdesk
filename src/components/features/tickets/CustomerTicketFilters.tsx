'use client';

import { useEffect, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { Model, type QuestionFilterModel } from 'survey-core';
import { toQuery } from '@/lib/utils/query-string';

const Survey = dynamic(() => import('survey-react-ui').then(({ Survey }) => Survey), { ssr: false });

type Category = { id: string; name: string };

type CustomerTicketFiltersProps = {
  categories: Category[];
  searchParams: Record<string, string>;
  basePath: '/tickets' | '/tickets/public';
  /** "Followed by me" on Public Tickets; off for visitors who aren't signed in. */
  showFollowedFilter?: boolean;
};

const statusChoices = [
  { value: 'active', text: 'Open' },
  { value: 'closed', text: 'Closed' },
];

const followedChoices = [
  { value: '1', text: 'Yes' },
  { value: '0', text: 'No' },
];

export function CustomerTicketFilters({ categories, searchParams, basePath, showFollowedFilter = true }: CustomerTicketFiltersProps) {
  const router = useRouter();
  const withFollowed = basePath === '/tickets/public' && showFollowedFilter;
  const categoriesKey = JSON.stringify(categories);
  const model = useMemo(() => {
    const products = JSON.parse(categoriesKey) as Category[];
    const fields = [
      { name: 'status', title: 'Status', choices: statusChoices },
      ...(products.length
        ? [{ name: 'category', title: 'Product', choices: products.map(({ id, name }) => ({ value: id, text: name })) }]
        : []),
      ...(withFollowed
        ? [{ name: 'followed', title: 'Followed by me', choices: followedChoices }]
        : []),
    ];

    return new Model({
      widthMode: 'responsive',
      showNavigationButtons: false,
      showCompletedPage: false,
      elements: [{
        type: 'filter',
        name: 'ticketFilters',
        titleLocation: 'hidden',
        showSearchBar: false,
        showPresets: false,
        showAllFiltersButton: false,
        fields: fields.map((field) => ({ ...field, fieldType: 'dropdown', operators: ['equal'] })),
      }],
    });
  }, [categoriesKey, withFollowed]);

  useEffect(() => {
    const filter = model.getQuestionByName('ticketFilters') as QuestionFilterModel;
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
    <div className="ticket-filter-control" aria-label="Ticket filters" role="group">
      <Survey model={model} />
    </div>
  );
}
