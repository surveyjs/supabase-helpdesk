'use client';

import { useEffect, useState } from 'react';
import { searchTicketLinkCandidates, type TicketLinkCandidate } from '@/lib/actions/merge';

export const ticketLookupButtonClass = 'rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';

export function TicketLookupSummary({ ticket }: { ticket: TicketLinkCandidate }) {
  return (
    <span className="min-w-0">
      <span className="block break-words font-medium text-gray-900">#{ticket.id} · {ticket.title}</span>
      <span className="block break-words text-xs text-gray-600">
        {ticket.contact} · <span className="capitalize">{ticket.status}</span>{ticket.isPrivate && ' · Private'}
      </span>
    </span>
  );
}

export function TicketLookup({
  ticketId,
  kind,
  onSelect,
}: {
  ticketId: number;
  kind: 'destination' | 'original';
  onSelect: (candidate: TicketLinkCandidate) => void;
}) {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<{ query: string; results: TicketLinkCandidate[]; error?: string }>();
  const term = query.trim();
  const matches = search?.query === term ? search : undefined;
  const inputId = `ticket-lookup-${kind}`;

  useEffect(() => {
    if (!term) return;
    let stale = false;
    const timeout = setTimeout(async () => {
      try {
        const results = await searchTicketLinkCandidates(ticketId, term);
        if (!stale) setSearch({ query: term, results });
      } catch {
        if (!stale) setSearch({ query: term, results: [], error: 'Could not search tickets. Try again.' });
      }
    }, 250);
    return () => {
      clearTimeout(timeout);
      stale = true;
    };
  }, [ticketId, term]);

  return (
    <div>
      <label htmlFor={inputId} className="mb-1.5 block font-medium">Find {kind} ticket</label>
      <input id={inputId} type="search" className="form-input w-full" autoFocus
        placeholder="Contact, ticket ID, or subject" value={query} onChange={(event) => setQuery(event.target.value)} />
      {term && (
        <div className="mt-2 max-h-44 overflow-y-auto rounded-md border border-gray-200">
          {!matches && <p role="status" className="p-3 text-gray-500">Searching…</p>}
          {matches?.error && <p role="alert" className="p-3 text-red-700">{matches.error}</p>}
          {matches && !matches.error && matches.results.length === 0 && (
            <p role="status" className="p-3 text-gray-500">No matching tickets.</p>
          )}
          {matches?.results.map((entry) => (
            <div key={entry.id} className="flex items-center justify-between gap-3 border-b border-gray-100 p-2.5 last:border-0">
              <TicketLookupSummary ticket={entry} />
              <button type="button" className={ticketLookupButtonClass}
                aria-label={`Select ticket #${entry.id} as ${kind}`} onClick={() => onSelect(entry)}>
                Select
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
