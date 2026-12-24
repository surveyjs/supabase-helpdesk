import Link from 'next/link';
import { createServerClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import { getUser } from '@/lib/supabase/auth';
import { isPublicTicketBrowsingEnabled } from '@/lib/tickets/public-browsing';
import { TicketSearchField } from '@/components/features/tickets/TicketSearchField';
import { TicketList } from '@/components/features/tickets/TicketList';
import { TicketListLoadError } from '@/components/features/tickets/TicketListLoadError';
import { CustomerTicketFilters } from '@/components/features/tickets/CustomerTicketFilters';
import { Pagination, clampPage } from '@/components/ui/Pagination';
import { parseCategoryParam } from '@/lib/filters/category-param';
import { toQuery } from '@/lib/utils/query-string';

const PAGE_SIZE = 20;

export default async function PublicTicketsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getUser();
  const supabase = await createServerClient();
  // Visitors who are not signed in get this page only while the admin allows
  // it (req 1.5, 16.10); the database hides everything from them otherwise.
  if (!user && !(await isPublicTicketBrowsingEnabled(supabase))) redirect('/login');

  const params = await searchParams;
  const statusFilter = (params.status as string) ?? 'all';
  const search = (params.q as string) ?? '';
  const requestedPage = Math.max(1, parseInt((params.page as string) ?? '1', 10) || 1);
  const category = parseCategoryParam(params.category);
  // "Followed by me" needs a signed-in user.
  const followedFilter = user && (params.followed === '1' || params.followed === '0') ? params.followed : undefined;
  const hasSearchOrFilters = Boolean(search.trim() || category || followedFilter || statusFilter === 'active' || statusFilter === 'closed');

  // Tickets in a private category are never public (#142), so the Product
  // filter leaves those categories out.
  const { data: categories, error: categoryError } = await supabase
    .from('categories')
    .select('id, name')
    .eq('is_private', false)
    .order('name');

  // Build query — public tickets only
  let query = supabase
    .from('tickets')
    .select('id, title, slug, status, created_at, updated_at, category:categories(name), ticket_followers()', { count: 'exact' })
    .is('merged_into_id', null)
    .eq('is_private', false)
    .order('updated_at', { ascending: false });

  // Product (category) filter (#120)
  if (category) query = query.eq('category_id', category);
  if (followedFilter && user) {
    query = query.eq('ticket_followers.user_id', user.id);
    query = followedFilter === '1'
      ? query.not('ticket_followers', 'is', null)
      : query.is('ticket_followers', null);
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

  const firstPage = await fetchPage(requestedPage);
  let { data: tickets, count, error: ticketError } = firstPage;
  if (requestedPage > 1 && ((!ticketError && (tickets ?? []).length === 0) || firstPage.status === 416)) {
    const probe = await fetchPage(1);
    const lastPage = clampPage(requestedPage, Math.ceil((probe.count ?? 0) / PAGE_SIZE));
    ({ data: tickets, count, error: ticketError } = probe.error || lastPage === 1 ? probe : await fetchPage(lastPage));
  }
  const loadFailed = Boolean(ticketError || categoryError);
  const totalPages = Math.ceil((count ?? 0) / PAGE_SIZE);
  const currentPage = clampPage(requestedPage, totalPages);

  const linkParams: Record<string, string> = {};
  if (statusFilter !== 'all') linkParams.status = statusFilter;
  if (search) linkParams.q = search;
  if (category) linkParams.category = category;
  if (followedFilter) linkParams.followed = followedFilter;

  const ticketsForList = (tickets ?? []).map((t) => {
    const cat = Array.isArray(t.category) ? t.category[0] : t.category;
    return { ...t, category_name: cat?.name ?? null };
  });

  return (
    <div>
      <h1 className="mb-6 text-2xl font-semibold text-gray-900">Public Tickets</h1>

      <div className="mb-4 grid items-start gap-x-2 gap-y-3 rounded-lg border border-gray-200 bg-white p-4 sm:grid-cols-[minmax(0,1fr)_auto]">
        <form method="get" action="/tickets/public" className="col-start-1 flex min-w-0 gap-2">
          {statusFilter !== 'all' && (
            <input type="hidden" name="status" value={statusFilter} />
          )}
          {followedFilter && <input type="hidden" name="followed" value={followedFilter} />}
          {category && <input type="hidden" name="category" value={category} />}
          <TicketSearchField
            label="Search public tickets"
            search={search}
            clearHref={`/tickets/public${toQuery({ ...linkParams, q: '' })}`}
          />
          <button
            type="submit"
            className="px-3 h-[36px] shrink-0 text-sm bg-gray-100 rounded hover:bg-gray-200 text-gray-700 focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            Search
          </button>
        </form>

        <div className="col-span-full min-w-0 sm:row-start-2">
          <CustomerTicketFilters
            categories={categories ?? []}
            basePath="/tickets/public"
            searchParams={linkParams}
            showFollowedFilter={!!user}
          />
        </div>
        {user && (
          <Link
            href="/tickets/new"
            className="inline-flex h-[36px] items-center justify-center whitespace-nowrap rounded bg-blue-600 px-3 text-sm text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 sm:col-start-2 sm:row-start-1"
          >
            Create Ticket
          </Link>
        )}
      </div>

      {loadFailed ? <TicketListLoadError /> : (
        <>
          <TicketList
            tickets={ticketsForList}
            showRelativeTime
            emptyMessage={hasSearchOrFilters ? 'No tickets match your search and filters.' : 'No public tickets yet.'}
          />
          <Pagination
            currentPage={currentPage}
            totalPages={totalPages}
            basePath="/tickets/public"
            searchParams={linkParams}
            pageSize={PAGE_SIZE}
          />
        </>
      )}
    </div>
  );
}
