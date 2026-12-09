import Link from 'next/link';
import { createServerClient } from '@/lib/supabase/server';
import { requireAuth } from '@/lib/supabase/auth';
import { TicketSearchField } from '@/components/features/tickets/TicketSearchField';
import { TicketList } from '@/components/features/tickets/TicketList';
import { StatusFilter } from '@/components/features/tickets/StatusFilter';
import { Pagination, clampPage } from '@/components/ui/Pagination';
import { FollowedByMeFilter } from './FollowedByMeFilter';
import { CategorySelect } from '@/components/features/tickets/CategorySelect';
import { parseCategoryParam } from '@/lib/filters/category-param';
import { toQuery } from '@/lib/utils/query-string';

const PAGE_SIZE = 20;

export default async function PublicTicketsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireAuth();
  const supabase = await createServerClient();

  const params = await searchParams;
  const statusFilter = (params.status as string) ?? 'all';
  const search = (params.q as string) ?? '';
  const requestedPage = Math.max(1, parseInt((params.page as string) ?? '1', 10) || 1);
  const category = parseCategoryParam(params.category);
  const followedByMe = params.followed === '1';

  const { data: categories } = await supabase.from('categories').select('id, name').order('name');

  // Build query — public tickets only
  let query = supabase
    .from('tickets')
    .select('id, title, slug, status, created_at, updated_at, category:categories(name), ticket_followers()', { count: 'exact' })
    .eq('is_private', false)
    .order('updated_at', { ascending: false });

  // Product (category) filter (#120)
  if (category) query = query.eq('category_id', category);
  if (followedByMe) {
    query = query.eq('ticket_followers.user_id', user.id).not('ticket_followers', 'is', null);
  }

  // Status filter
  if (statusFilter === 'active') {
    query = query.in('status', ['open', 'pending']);
  } else if (statusFilter === 'closed') {
    query = query.eq('status', 'closed');
  }

  // Full-text search
  if (search.trim()) {
    const searchTerms = search.trim().split(/\s+/).join(' & ');
    query = query.textSearch('search_vector', searchTerms, { type: 'plain', config: 'english' });
  }

  // Pagination; a page past the end (e.g. ?page=999) re-queries the last page.
  const fetchPage = (forPage: number) => {
    const from = (forPage - 1) * PAGE_SIZE;
    return query.range(from, from + PAGE_SIZE - 1);
  };

  let { data: tickets, count } = await fetchPage(requestedPage);
  if (requestedPage > 1 && (tickets ?? []).length === 0) {
    const probe = await fetchPage(1);
    const lastPage = clampPage(requestedPage, Math.ceil((probe.count ?? 0) / PAGE_SIZE));
    ({ data: tickets, count } = lastPage === 1 ? probe : await fetchPage(lastPage));
  }
  const totalPages = Math.ceil((count ?? 0) / PAGE_SIZE);
  const currentPage = clampPage(requestedPage, totalPages);

  const linkParams: Record<string, string> = {};
  if (statusFilter !== 'all') linkParams.status = statusFilter;
  if (search) linkParams.q = search;
  if (category) linkParams.category = category;
  if (followedByMe) linkParams.followed = '1';

  const ticketsForList = (tickets ?? []).map((t) => {
    const cat = Array.isArray(t.category) ? t.category[0] : t.category;
    return { ...t, category_name: cat?.name ?? null };
  });

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-semibold text-gray-900">Public Tickets</h1>
        <Link
          href="/tickets"
          className="text-sm text-blue-600 hover:text-blue-800"
        >
          ← Back to My Tickets
        </Link>
      </div>

      <form method="get" action="/tickets/public" className="mb-4 space-y-3">
        {statusFilter !== 'all' && (
          <input type="hidden" name="status" value={statusFilter} />
        )}
        {followedByMe && <input type="hidden" name="followed" value="1" />}
        {category && <input type="hidden" name="category" value={category} />}
        <div className="flex flex-wrap gap-2 max-w-2xl">
          <TicketSearchField
            label="Search public tickets"
            search={search}
            clearHref={`/tickets/public${toQuery({ ...linkParams, q: '' })}`}
          />
          <button
            type="submit"
            className="px-3 h-[36px] text-sm bg-gray-100 rounded hover:bg-gray-200 text-gray-700"
          >
            Search
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <StatusFilter
            current={statusFilter}
            basePath="/tickets/public"
            searchParams={linkParams}
          />
          <CategorySelect
            categories={categories ?? []}
            current={category}
            basePath="/tickets/public"
            searchParams={linkParams}
          />
          <FollowedByMeFilter checked={followedByMe} />
        </div>
      </form>

      <form id="public-tickets-followed-filter" method="get" action="/tickets/public">
        {Object.entries(linkParams).filter(([name]) => name !== 'followed').map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        {!followedByMe && <input type="hidden" name="followed" value="1" />}
      </form>

      {ticketsForList.length > 0 ? (
        <TicketList tickets={ticketsForList} showRelativeTime />
      ) : (
        <div className="py-12 text-center">
          <h2 className="text-lg font-semibold text-gray-900">Nothing found</h2>
          <p className="mt-1 text-sm text-gray-600">Try changing the query or filters</p>
        </div>
      )}

      <Pagination
        currentPage={currentPage}
        totalPages={totalPages}
        basePath="/tickets/public"
        searchParams={linkParams}
        pageSize={PAGE_SIZE}
      />
    </div>
  );
}
