'use client';

import { useMemo } from 'react';
import { DropdownFilterControl } from '@/components/features/survey/DropdownFilterControl';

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
  const withFollowed = basePath === '/tickets/public' && showFollowedFilter;
  const categoriesKey = JSON.stringify(categories);
  const fields = useMemo(() => {
    const products = JSON.parse(categoriesKey) as Category[];
    return [
      { name: 'status', title: 'Status', choices: statusChoices },
      ...(products.length
        ? [{ name: 'category', title: 'Product', choices: products.map(({ id, name }) => ({ value: id, text: name })) }]
        : []),
      ...(withFollowed
        ? [{ name: 'followed', title: 'Followed by me', choices: followedChoices }]
        : []),
    ];
  }, [categoriesKey, withFollowed]);

  return <DropdownFilterControl fields={fields} searchParams={searchParams} basePath={basePath} label="Ticket filters" />;
}
