import { dataToUrlParams, type TicketFilterData } from '@/lib/filters/ticket-filter';

export function viewFilterParams(data: TicketFilterData, defaultSort: string | undefined) {
  return dataToUrlParams({
    ...data,
    q: undefined,
    sort: data.sort === defaultSort ? undefined : data.sort,
    status: data.status?.length ? [...data.status].sort() : undefined,
    tags: data.tags ? [...data.tags].sort() : undefined,
  });
}
