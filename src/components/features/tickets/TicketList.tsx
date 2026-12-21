import Link from 'next/link';
import { IntentPrefetchLink } from '@/components/ui/IntentPrefetchLink';
import { Badge } from '@/components/ui/Badge';
import { formatElapsedTime } from '@/lib/utils/time';

type TicketEntry = {
  id: number;
  title: string;
  slug: string;
  status: string;
  merged_into_id?: number | null;
  updated_at: string;
  created_at?: string;
  creator_name?: string;
  category_name?: string | null;
};

export function TicketList({ tickets, showCreator, showRelativeTime, emptyMessage, showCreateFirstTicket }: {
  tickets: TicketEntry[];
  showCreator?: boolean;
  showRelativeTime?: boolean;
  emptyMessage: string;
  showCreateFirstTicket?: boolean;
}) {
  if (tickets.length === 0) {
    return (
      <div className="text-center py-12 text-gray-500">
        <p className="text-lg">{emptyMessage}</p>
        {showCreateFirstTicket && (
          <Link
            href="/tickets/new"
            className="mt-4 inline-flex rounded bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            Create your first ticket
          </Link>
        )}
      </div>
    );
  }

  const showCreated = tickets.some((ticket) => Boolean(ticket.created_at));
  const desktopColumns = 'sm:grid-cols-[minmax(0,1fr)_6rem_7rem_7rem]';

  return (
    <div className="rounded-lg border border-gray-200 bg-white">
      {showCreated && (
        <div className={"hidden gap-x-4 border-b border-gray-200 px-4 py-2 text-xs font-semibold text-gray-600 sm:grid " + desktopColumns}>
          <span>Subject</span>
          <span>Status</span>
          <span>Created</span>
          <span>Modified</span>
        </div>
      )}
      <ul className="divide-y divide-gray-200">
        {tickets.map((ticket) => (
          <li key={ticket.id}>
            <IntentPrefetchLink
              href={`/tickets/${ticket.id}/${ticket.slug}`}
              className="block px-4 py-3 hover:bg-gray-50 transition-colors"
            >
              <div className={showCreated
                ? 'grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 ' + desktopColumns
                : 'flex items-center justify-between gap-4'
              }>
                <div className={showCreated
                  ? 'col-span-3 min-w-0 sm:col-span-1'
                  : 'flex min-w-0 items-center gap-3'
                }>
                  {!showCreated && <Badge variant="status" value={ticket.merged_into_id ? 'merged' : ticket.status} />}
                  <span className="block truncate text-sm font-medium text-gray-900">
                    {ticket.title}
                  </span>
                  {showCreated && (
                    <div className="mt-0.5 truncate text-xs font-normal text-gray-600">
                      {ticket.category_name && (
                        <>
                          <span data-testid="ticket-category">{ticket.category_name}</span>
                          {' · '}
                        </>
                      )}
                      #{ticket.id}
                      {showCreator && ticket.creator_name && ` · ${ticket.creator_name}`}
                    </div>
                  )}
                  {!showCreated && ticket.category_name && (
                    <span className="hidden sm:inline text-xs text-gray-600 bg-gray-100 rounded-full px-2 py-0.5 shrink-0" data-testid="ticket-category">
                      {ticket.category_name}
                    </span>
                  )}
                  {!showCreated && showCreator && ticket.creator_name && (
                    <span className="text-xs text-gray-500 shrink-0">
                      by {ticket.creator_name}
                    </span>
                  )}
                </div>
                {showCreated && (
                  <div>
                    <Badge variant="status" value={ticket.merged_into_id ? 'merged' : ticket.status} />
                  </div>
                )}
                {showCreated && (
                  <div className="text-xs text-gray-500">
                    {ticket.created_at && <time dateTime={ticket.created_at}>
                      {new Date(ticket.created_at).toLocaleString(undefined, {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                    </time>}
                  </div>
                )}
                <time
                  dateTime={ticket.updated_at}
                  className={showCreated
                    ? 'whitespace-nowrap text-xs text-gray-500'
                    : 'shrink-0 whitespace-nowrap text-right text-xs text-gray-500'
                  }
                >
                  {showRelativeTime
                    ? formatElapsedTime(ticket.updated_at)
                    : new Date(ticket.updated_at).toLocaleDateString()}
                </time>
              </div>
            </IntentPrefetchLink>
          </li>
        ))}
      </ul>
    </div>
  );
}
