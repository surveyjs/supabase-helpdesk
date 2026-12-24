import Link from 'next/link';
import { createServerClient } from '@/lib/supabase/server';
import { requireAgent } from '@/lib/supabase/auth';
import { getProfile } from '@/lib/supabase/auth';
import { changeArticleStatus, deleteArticle } from '@/lib/actions/kb';
import { DropdownFilterControl } from '@/components/features/survey/DropdownFilterControl';
import { TicketSearchField } from '@/components/features/tickets/TicketSearchField';
import { Badge } from '@/components/ui/Badge';
import { RowActions, RowActionSubmit } from '@/components/ui/RowActions';
import { toQuery } from '@/lib/utils/query-string';
import { KbVisibilitySwitch } from './KbVisibilitySwitch';

const secondaryButtonClass = 'h-[36px] shrink-0 rounded bg-gray-100 px-3 text-sm text-gray-700 hover:bg-gray-200 focus-visible:outline-2 focus-visible:outline-blue-600';

const statusChoices = [
  { value: 'draft', text: 'Draft' },
  { value: 'published', text: 'Published' },
  { value: 'archived', text: 'Archived' },
];

const articleStatusActions: Record<string, { label: string; status: string }> = {
  draft: { label: 'Publish', status: 'published' },
  published: { label: 'Archive', status: 'archived' },
  archived: { label: 'Unpublish', status: 'draft' },
};

function ArticleActions({ article, layout }: {
  article: { id: string | number; title: string; status: string };
  layout: 'card' | 'table';
}) {
  const statusAction = articleStatusActions[article.status];

  return (
    <RowActions key={article.status} id={`article-${layout}-actions-${article.id}`} label={`Actions for ${article.title}`}>
      {statusAction && (
        <form action={changeArticleStatus}>
          <input type="hidden" name="article_id" value={article.id} />
          <input type="hidden" name="status" value={statusAction.status} />
          <RowActionSubmit>{statusAction.label}</RowActionSubmit>
        </form>
      )}
      <form action={deleteArticle}>
        <input type="hidden" name="article_id" value={article.id} />
        <RowActionSubmit destructive>Delete</RowActionSubmit>
      </form>
    </RowActions>
  );
}

export default async function KbManagePage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; category?: string; q?: string; page?: string }>;
}) {
  await requireAgent();
  const profile = await getProfile();
  const isAdmin = profile?.role === 'admin';
  const supabase = await createServerClient();
  const { status, category, q, page } = await searchParams;
  const search = q?.trim() ?? '';
  const filters: Record<string, string> = {};
  if (statusChoices.some((choice) => choice.value === status) && status) filters.status = status;
  if (category) filters.category = category;
  const searchFilters = search ? { ...filters, q: search } : filters;

  // Fetch KB visibility setting
  const { data: kbSetting } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', 'kb_visible')
    .single();

  const kbVisible = kbSetting?.value === 'true';

  // Fetch categories for filter dropdown
  const { data: categories } = await supabase
    .from('kb_categories')
    .select('id, name')
    .order('display_order');

  // Fetch page size
  const { data: pageSetting } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', 'other_lists_page_size')
    .single();
  const pageSize = pageSetting ? parseInt(pageSetting.value, 10) || 10 : 10;
  const pageNum = parseInt(page ?? '1', 10) || 1;
  const from = (pageNum - 1) * pageSize;
  const to = from + pageSize - 1;

  // Build query
  let query = supabase
    .from('kb_articles')
    .select(`
      id, title, status, helpful_count, not_helpful_count, edited_at, created_at,
      category:kb_categories(id, name),
      author:profiles!kb_articles_author_id_fkey(id, display_name),
      last_editor:profiles!kb_articles_last_editor_id_fkey(id, display_name)
    `, { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(from, to);

  if (filters.status) {
    query = query.eq('status', filters.status);
  }
  if (category) {
    query = query.eq('category_id', category);
  }
  if (search) {
    query = query.ilike('title', `%${search}%`);
  }

  const { data: articles, count } = await query;
  const articleRows = (articles ?? []).map((article) => {
    const category = Array.isArray(article.category) ? article.category[0] : article.category;
    const author = Array.isArray(article.author) ? article.author[0] : article.author;
    const lastEditor = Array.isArray(article.last_editor) ? article.last_editor[0] : article.last_editor;
    return {
      article,
      categoryName: category?.name,
      authorName: author?.display_name ?? '—',
      editorName: lastEditor && lastEditor.id !== author?.id ? lastEditor.display_name : null,
      date: article.edited_at ?? article.created_at,
      dateLabel: new Date(article.edited_at ?? article.created_at).toLocaleDateString(),
    };
  });
  const totalPages = Math.ceil((count ?? 0) / pageSize);

  const filterFields = [
    { name: 'status', title: 'Status', choices: statusChoices },
    { name: 'category', title: 'Category', choices: (categories ?? []).map(({ id, name }) => ({ value: String(id), text: name })) },
  ];
  const thClass = 'px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase whitespace-nowrap';

  return (
    <div>
      <h1 className="text-2xl font-semibold text-gray-900 mb-6">Manage Articles</h1>

      <div className="mb-6 rounded-lg border border-gray-200 bg-white p-4">
        <KbVisibilitySwitch visible={kbVisible} canEdit={isAdmin} />
      </div>

      {/* Filters */}
      <div className="mb-4 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-3 rounded-lg border border-gray-200 bg-white p-4 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
        <form action="/kb/manage" method="get" className="col-span-2 flex gap-2">
          {Object.entries(filters).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <TicketSearchField
            key={search}
            label="Search articles"
            placeholder="Search articles"
            search={search}
            clearHref={'/kb/manage' + toQuery(filters)}
          />
          <button type="submit" className={secondaryButtonClass}>
            Search
          </button>
        </form>
        <div className="article-filter-control col-span-full min-w-0 sm:row-start-2">
          <DropdownFilterControl fields={filterFields} searchParams={searchFilters} basePath="/kb/manage" label="Article filters" />
        </div>
        <Link
          href="/kb/manage/new"
          className="col-span-full inline-flex h-[36px] items-center justify-center whitespace-nowrap rounded bg-blue-600 px-3 text-sm text-white hover:bg-blue-700 sm:col-span-1 sm:col-start-3 sm:row-start-1"
        >
          New Article
        </Link>
      </div>

      {articleRows.length === 0 ? (
        <p className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-500">No articles found.</p>
      ) : (
        <>
          <ul className="space-y-2 lg:hidden" aria-label="Articles">
            {articleRows.map(({ article, categoryName, authorName, editorName, date, dateLabel }) => (
              <li key={article.id} className="flex items-start gap-2 rounded-lg border border-gray-200 bg-white p-3">
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/kb/manage/${article.id}`}
                    title={article.title}
                    className="line-clamp-2 break-words text-sm font-medium text-gray-900"
                  >
                    {article.title}
                  </Link>
                  {categoryName && <p className="mt-1 break-words text-xs text-gray-500">{categoryName}</p>}
                  <p className="mt-1 break-words text-xs text-gray-700">
                    {authorName} <span aria-hidden="true">·</span>{' '}
                    <time className="text-gray-500" dateTime={date}>{dateLabel}</time>
                  </p>
                  {editorName && <p className="break-words text-xs text-gray-500">edited by {editorName}</p>}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Badge variant="status" value={article.status} />
                    <span className="text-xs text-gray-600">
                      👍 {article.helpful_count} · 👎 {article.not_helpful_count}
                    </span>
                  </div>
                </div>
                <div className="-mr-1 -mt-1 shrink-0">
                  <ArticleActions article={article} layout="card" />
                </div>
              </li>
            ))}
          </ul>

          <div className="hidden overflow-x-auto rounded-lg border border-gray-200 bg-white lg:block">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b border-gray-200">
                <tr>
                  <th scope="col" className={thClass}>Title</th>
                  <th scope="col" className={thClass}>Category</th>
                  <th scope="col" className={thClass}>Status</th>
                  <th scope="col" className={thClass}>Author</th>
                  <th scope="col" className={thClass}>Feedback</th>
                  <th scope="col" className={thClass}>Date</th>
                  <th scope="col" className="w-px"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {articleRows.map(({ article, categoryName, authorName, editorName, dateLabel }) => (
                  <tr key={article.id}>
                    <td className="px-3 py-2">
                      <Link
                        href={`/kb/manage/${article.id}`}
                        title={article.title}
                        className="text-sm font-medium text-gray-900 line-clamp-2 break-words"
                      >
                        {article.title}
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-gray-600">
                      {categoryName ?? '—'}
                    </td>
                    <td className="px-3 py-2">
                      <Badge variant="status" value={article.status} />
                    </td>
                    <td className="px-3 py-2 text-sm text-gray-700">
                      {authorName}
                      {editorName && (
                        <span className="text-xs text-gray-500 block">
                          edited by {editorName}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-gray-600">
                      👍 {article.helpful_count} · 👎 {article.not_helpful_count}
                    </td>
                    <td className="px-3 py-2 text-gray-500 text-xs">
                      {dateLabel}
                    </td>
                    <td className="px-2 py-2 text-center">
                      <ArticleActions article={article} layout="table" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="mt-4 flex items-center gap-2 justify-center">
          {pageNum > 1 && (
            <Link
              href={'/kb/manage' + toQuery({ ...searchFilters, page: String(pageNum - 1) })}
              className="px-3 py-1 text-sm border border-gray-300 rounded hover:bg-gray-50"
            >
              Previous
            </Link>
          )}
          <span className="text-sm text-gray-600">
            Page {pageNum} of {totalPages}
          </span>
          {pageNum < totalPages && (
            <Link
              href={'/kb/manage' + toQuery({ ...searchFilters, page: String(pageNum + 1) })}
              className="px-3 py-1 text-sm border border-gray-300 rounded hover:bg-gray-50"
            >
              Next
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
