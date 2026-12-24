import { redirect } from 'next/navigation';
import { createServerClient } from '@/lib/supabase/server';
import { requireAgent } from '@/lib/supabase/auth';
import {
  getAgentTickets,
  getFilterOptions,
  getSavedViews,
  hasSlaPolicies,
  filterDataToQueryFilters,
  type AgentTicketRow,
} from '@/lib/queries/agent-dashboard';
import { IntentPrefetchLink } from '@/components/ui/IntentPrefetchLink';
import { formatElapsedTime } from '@/lib/utils/time';
import { ticketLicenseStatus } from '@/lib/tickets/license';
import { TicketSearchField } from '@/components/features/tickets/TicketSearchField';
import { Badge } from '@/components/ui/Badge';
import { DisplayName } from '@/components/features/users/DisplayName';
import { Pagination, clampPage } from '@/components/ui/Pagination';
import { PrivateIcon } from '@/components/ui/PrivateIcon';
import { RealtimeDashboard } from '@/components/features/agent/RealtimeDashboard';
import { AssignToMeButton, DashboardSelfAssignment } from '@/components/features/agent/DashboardSelfAssignment';
import { BulkSelectProvider } from '@/components/features/bulk-actions/BulkSelectProvider';
import { TicketCheckbox, SelectAllCheckbox } from '@/components/features/bulk-actions/TicketCheckbox';
import { BulkActionToolbar } from '@/components/features/bulk-actions/BulkActionToolbar';
import { ViewsAndFiltersPanel } from './ViewsAndFiltersPanel';
import { viewFilterParams } from './view-filter-params';
import { parseAgentDashboardTemplate } from '@/lib/constants/survey-ui-config';
import { getTemplateDefaultSort } from '@/lib/filters/ticket-filter-survey';
import {
  dataToUrlParams,
  generateSqlFromJson,
  urlParamsToData,
  type TicketFilterData,
} from '@/lib/filters/ticket-filter';

const SLA_LABELS: Record<string, string> = {
  breached: 'Breached',
  approaching: 'Approaching',
  on_track: 'On track',
  met: 'On track',
};

/** Label of a ticket's SLA state, or null when no SLA applies to it. */
function slaLabel(status: AgentTicketRow['sla_status']): string | null {
  if (!status || status === 'no_sla') return null;
  return SLA_LABELS[status] ?? status.replace('_', ' ');
}

function UrgentIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      role="img"
      aria-label="Urgent"
      className="size-3.5 shrink-0 text-red-600"
    >
      <title>Urgent</title>
      <circle cx="8" cy="8" r="7.5" fill="currentColor" />
      <path d="M8 4.25v4.25" stroke="white" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="11.5" r="0.9" fill="white" />
    </svg>
  );
}

function TicketTitle({
  title,
  isPrivate,
  isUrgent,
}: {
  title: string;
  isPrivate: boolean;
  isUrgent: boolean;
}) {
  if (!isPrivate && !isUrgent) return title;

  const lastWord = /\S+\s*$/.exec(title);

  return (
    <>
      {title.slice(0, lastWord?.index ?? title.length)}
      <span className="inline-flex max-w-full items-center gap-1">
        <span className="min-w-0 break-words">{lastWord?.[0].trimEnd()}</span>
        {isPrivate && <PrivateIcon />}
        {isUrgent && <UrgentIcon />}
      </span>
    </>
  );
}

export default async function AgentDashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireAgent();
  const supabase = await createServerClient();

  // Get the current role for bulk actions.
  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (!profile) redirect('/');

  const params = await searchParams;

  const [{ data: surveyUiSetting }, { data: aiFilterSetting }] = await Promise.all([
    supabase.from('app_settings').select('value').eq('key', 'survey_agent_dashboard_template').maybeSingle(),
    supabase.from('app_settings').select('value').eq('key', 'ai_filter_enabled').maybeSingle(),
  ]);
  const aiFilterEnabled = aiFilterSetting?.value === 'true';

  const surveyFilterTemplate = parseAgentDashboardTemplate(surveyUiSetting?.value as string | null);

  const requestedViewId = typeof params.view === 'string' ? params.view : null;
  const pageParam = typeof params.page === 'string' ? params.page : '1';
  const urlFilterData: TicketFilterData = urlParamsToData(params);

  // Existing shared view URLs still load their saved filter definition.
  const activeView = requestedViewId
    ? (await getSavedViews(user.id)).find((view) => view.id === requestedViewId)
    : undefined;
  const activeDefinition = activeView?.definition ?? {
    name: '',
    type: 'json' as const,
    data: urlFilterData,
    sql: generateSqlFromJson(urlFilterData),
  };
  const searchOverride = typeof params.q === 'string' ? params.q.trim() : urlFilterData.q;
  const search = searchOverride ?? activeDefinition.data.q ?? '';
  const isViewDraft = Boolean(activeView && params.draft === '1');
  const filterData = isViewDraft ? urlFilterData : activeDefinition.data;
  const effectiveData: TicketFilterData = { ...filterData, q: search || undefined };
  const templateDefaultSort = getTemplateDefaultSort(surveyFilterTemplate);
  if (effectiveData.sort === undefined && templateDefaultSort !== undefined) {
    effectiveData.sort = templateDefaultSort;
  }

  const draftFilters = viewFilterParams(effectiveData, templateDefaultSort);
  const requestedPage = Math.max(1, parseInt(pageParam, 10) || 1);

  const [firstResult, filterOptions, showSla] =
    await Promise.all([
      getAgentTickets(filterDataToQueryFilters(effectiveData, pageParam)),
      getFilterOptions(),
      hasSlaPolicies(),
    ]);

  // A page past the end (e.g. ?page=999) reports no total, so learn it from page 1 and
  // show the last page instead of an empty list.
  let result = firstResult;
  if (requestedPage > 1 && result.tickets.length === 0) {
    const probe = await getAgentTickets(filterDataToQueryFilters(effectiveData, '1'));
    const lastPage = clampPage(requestedPage, Math.ceil(probe.total / probe.pageSize));
    result =
      lastPage === 1
        ? probe
        : await getAgentTickets(filterDataToQueryFilters(effectiveData, String(lastPage)));
  }
  const { tickets, total, pageSize } = result;
  const urgentTagIds = filterOptions.tags
    .filter((tag) => tag.name.toLowerCase() === 'urgent')
    .map((tag) => tag.id);
  const urgentTicketIds = new Set<number>();
  if (urgentTagIds.length > 0 && tickets.length > 0) {
    const { data: urgentTags } = await supabase
      .from('ticket_tags')
      .select('ticket_id')
      .in('tag_id', urgentTagIds)
      .in('ticket_id', tickets.map((ticket) => ticket.id));

    for (const tag of urgentTags ?? []) urgentTicketIds.add(tag.ticket_id);
  }
  const totalPages = Math.ceil(total / pageSize);
  const currentPage = clampPage(requestedPage, totalPages);

  // Build URL search params for pagination links (preserve view OR active filters)
  const linkParams: Record<string, string> = {};
  if (activeView) {
    linkParams.view = activeView.id;
    if (isViewDraft) {
      linkParams.draft = '1';
      Object.assign(linkParams, Object.fromEntries(draftFilters));
    }
    if (searchOverride !== undefined) linkParams.q = searchOverride;
  } else {
    Object.assign(linkParams, Object.fromEntries(dataToUrlParams({
      ...effectiveData,
      sort: effectiveData.sort === templateDefaultSort ? undefined : effectiveData.sort,
    })));
  }

  const searchParamsWithoutQuery = { ...linkParams };
  delete searchParamsWithoutQuery.q;
  const clearSearchParams = new URLSearchParams(searchParamsWithoutQuery);
  if (activeView?.definition.data.q) clearSearchParams.set('q', '');
  const clearSearchQuery = clearSearchParams.toString();
  const clearSearchHref = clearSearchQuery ? `/agent?${clearSearchQuery}` : '/agent';

  const visibleTicketIds = tickets.map((ticket) => ticket.id);
  const thClass = 'px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase';

  return (
    <DashboardSelfAssignment
      className="xl:mx-[calc((100%_-_min(100vw,var(--container-7xl)))_/_2)] xl:w-[min(100vw,var(--container-7xl))] xl:px-6"
      toolbar={
        <>
          <h1 className="sr-only">Agent Dashboard</h1>

          <div className="mb-4 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-3 rounded-lg border border-gray-200 bg-white p-4 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
            <form action="/agent" method="get" className="col-span-2 flex gap-2">
              {Object.entries(searchParamsWithoutQuery).map(([name, value]) => (
                <input key={name} type="hidden" name={name} value={value} />
              ))}
              <TicketSearchField key={search} label="Search tickets" search={search} clearHref={clearSearchHref} />
              <button type="submit" className="h-[36px] shrink-0 rounded bg-gray-100 px-3 text-sm text-gray-700 hover:bg-gray-200 focus-visible:outline-2 focus-visible:outline-blue-600">
                Search
              </button>
            </form>

            <div className="col-span-full min-w-0 sm:row-start-2">
              <ViewsAndFiltersPanel
                agentId={user.id}
                filterOptions={filterOptions}
                template={surveyFilterTemplate}
                activeViewId={activeView?.id ?? null}
                initialData={effectiveData}
                activeDefinition={activeDefinition}
                aiFilterEnabled={aiFilterEnabled}
              />
            </div>

            <IntentPrefetchLink
              href="/tickets/new"
              className="col-span-full inline-flex h-[36px] items-center justify-center whitespace-nowrap rounded bg-blue-600 px-3 text-sm text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 sm:col-span-1 sm:col-start-3 sm:row-start-1"
              data-testid="agent-create-ticket-btn"
            >
              Create Ticket
            </IntentPrefetchLink>
          </div>

          <p role="status" className="sr-only" data-testid="result-count">
            {total} ticket{total !== 1 ? 's' : ''} found
          </p>
        </>
      }
    >
      {/* Ticket List */}
      {tickets.length === 0 ? (
        <div className="text-center py-12 text-gray-500">
          No tickets match your filters.
        </div>
      ) : (
        <BulkSelectProvider visibleTicketIds={visibleTicketIds}>
          <BulkActionToolbar
            agents={filterOptions.agents}
            tags={filterOptions.tags}
            isAdmin={profile.role === 'admin'}
          />
          {/* Card layout below lg */}
          <ul className="lg:hidden space-y-2" data-testid="agent-ticket-cards">
            {tickets.map((ticket) => {
              const isUrgent = urgentTicketIds.has(ticket.id);
              const sla = slaLabel(ticket.sla_status);
              return (
                <li key={ticket.id} className="bg-white rounded-lg border border-gray-200 py-3 pr-3 flex items-start">
                  <div className="w-8 pointer-coarse:w-11 shrink-0 flex justify-center pt-0.5 pointer-coarse:pt-0">
                    <TicketCheckbox ticketId={ticket.id} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex">
                      <IntentPrefetchLink
                        href={`/tickets/${ticket.id}/${ticket.slug}`}
                        title={ticket.title}
                        className={`min-w-0 text-sm font-medium text-gray-900 break-words focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none rounded ${ticket.is_private || isUrgent ? '' : 'line-clamp-2'}`}
                      >
                        <TicketTitle title={ticket.title} isPrivate={ticket.is_private} isUrgent={isUrgent} />
                      </IntentPrefetchLink>
                    </div>
                    <div className="flex items-center gap-1 mt-1 text-xs text-gray-500 min-w-0">
                      <span className="truncate min-w-0">
                        <DisplayName
                          userId={ticket.creator_id}
                          displayName={ticket.creator_display_name ?? 'User'}
                          isCurrentUserAgent={true}
                          className="text-gray-900 hover:underline"
                        />
                      </span>
                      {ticketLicenseStatus(ticket.custom_fields) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="whitespace-nowrap">{ticketLicenseStatus(ticket.custom_fields)}</span>
                        </>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500">
                      {ticket.agent_display_name ?? 'Unassigned'}
                      {ticket.assigned_agent_id === null && <AssignToMeButton ticketId={ticket.id} />}
                    </div>
                    <div className="mt-1 text-xs text-gray-500">
                      <time
                        dateTime={ticket.updated_at}
                        title={new Date(ticket.updated_at).toLocaleString()}
                        data-testid="updated-time"
                      >
                        Updated: {formatElapsedTime(ticket.updated_at)}
                      </time>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      <Badge variant="status" value={ticket.status} />
                      {sla && <span className="text-xs text-gray-900">SLA: {sla}</span>}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          {/* Table layout from lg */}
          <div
            className="hidden lg:block bg-white rounded-lg border border-gray-200 overflow-x-auto"
            data-testid="agent-ticket-table"
          >
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th scope="col" className="w-8 px-2 py-2 text-center">
                    <SelectAllCheckbox ticketIds={visibleTicketIds} />
                  </th>
                  <th scope="col" className={thClass}>ID</th>
                  <th scope="col" className={`${thClass} xl:w-[23%]`}>Subject</th>
                  <th scope="col" className={thClass}>Submitter</th>
                  <th scope="col" className={thClass}>Status</th>
                  {showSla && <th scope="col" className={thClass}>SLA</th>}
                  <th scope="col" className={`${thClass} xl:w-[12%]`}>Created</th>
                  <th scope="col" className={`${thClass} w-px`}>Activity</th>
                  <th scope="col" className={`${thClass} w-px`}>Assignee</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {tickets.map((ticket) => {
                  const isUrgent = urgentTicketIds.has(ticket.id);
                  const sla = slaLabel(ticket.sla_status);
                  const subjectMeta = [ticket.type_name, ticket.category_name].filter(Boolean).join(' · ');
                  const license = ticketLicenseStatus(ticket.custom_fields);
                  const tier = ticket.creator_tier_active && ticket.creator_tier_key
                    ? ticket.creator_tier_display_name
                    : null;
                  const licenseLabel = [...new Set([tier, license].filter(Boolean))].join(' · ');
                  return (
                    <tr key={ticket.id} className="group hover:bg-gray-50">
                      <td className="px-2 py-2 text-center">
                        <TicketCheckbox ticketId={ticket.id} />
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-xs text-gray-600">#{ticket.id}</td>
                      <td className="px-3 py-2">
                        <div className="flex">
                          <IntentPrefetchLink
                            href={`/tickets/${ticket.id}/${ticket.slug}`}
                            title={ticket.title}
                            className={`min-w-0 text-sm font-medium text-gray-900 break-words ${ticket.is_private || isUrgent ? '' : 'line-clamp-2'}`}
                          >
                            <TicketTitle title={ticket.title} isPrivate={ticket.is_private} isUrgent={isUrgent} />
                          </IntentPrefetchLink>
                        </div>
                        {subjectMeta && (
                          <div className="mt-0.5 text-xs font-normal text-gray-600">{subjectMeta}</div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-sm text-gray-700">
                        <div className="max-w-[10rem] truncate whitespace-nowrap">
                          <DisplayName
                            userId={ticket.creator_id}
                            displayName={ticket.creator_display_name ?? 'User'}
                            isCurrentUserAgent={true}
                            className="text-gray-900 hover:underline"
                          />
                        </div>
                        {licenseLabel && (
                          <div data-testid="license-status" className="mt-0.5 text-xs font-normal text-gray-600">
                            {licenseLabel}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <Badge variant="status" value={ticket.status} />
                      </td>
                      {showSla && (
                        <td className="px-3 py-2" data-testid={`sla-cell-${ticket.id}`}>
                          {sla ? (
                            <span className="whitespace-nowrap text-xs text-gray-900">
                              {sla}
                            </span>
                          ) : (
                            <span className="text-xs text-gray-500">—</span>
                          )}
                        </td>
                      )}
                      <td className="px-3 py-2 text-xs text-gray-500">
                        <time dateTime={ticket.created_at} data-testid="created-time">
                          {new Date(ticket.created_at).toLocaleString(undefined, {
                            dateStyle: 'short',
                            timeStyle: 'short',
                          })}
                        </time>
                      </td>
                      <td className="px-3 py-2 text-xs text-gray-500" data-testid="ticket-activity">
                        <div className="space-y-0.5">
                          <DashboardActivityTime at={ticket.updated_at} kind="updated" />
                          <DashboardActivityTime at={ticket.last_user_activity_at} kind="customer-activity" />
                        </div>
                      </td>
                      <td className="px-3 py-2 text-sm text-gray-700" data-testid={`agent-cell-${ticket.id}`}>
                        <div className="flex items-center justify-between gap-6">
                          <span className="max-w-[10rem] truncate whitespace-nowrap">
                            {ticket.agent_display_name ?? <span className="text-gray-500">Unassigned</span>}
                          </span>
                          {ticket.assigned_agent_id === null && (
                            <div className="shrink-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:opacity-0">
                              <AssignToMeButton ticketId={ticket.id} />
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </BulkSelectProvider>
      )}

      <Pagination
        currentPage={currentPage}
        totalPages={totalPages}
        basePath="/agent"
        searchParams={linkParams}
        pageSize={pageSize}
        totalItems={total}
      />

      {/* Realtime subscription for live dashboard updates */}
      <RealtimeDashboard />
    </DashboardSelfAssignment>
  );
}

function DashboardActivityTime({ at, kind }: { at: string; kind: 'customer-activity' | 'updated' }) {
  const label = kind === 'updated' ? 'Updated' : 'Customer';

  return (
    <time
      dateTime={at}
      title={`${label} ${new Date(at).toLocaleString()}`}
      className="block whitespace-nowrap"
      data-testid={`${kind}-time`}
    >
      <span>{label}</span> <span aria-hidden="true">·</span>{' '}
      {formatElapsedTime(at)}
    </time>
  );
}
