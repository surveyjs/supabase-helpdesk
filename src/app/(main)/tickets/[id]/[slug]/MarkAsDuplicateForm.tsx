'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { markAsDuplicate } from '@/lib/actions/duplicate';
import type { TicketLinkCandidate } from '@/lib/actions/merge';
import { TicketActionButton } from './TicketActionButton';
import { TicketLookup, TicketLookupSummary, ticketLookupButtonClass } from './TicketLookup';

export function MarkAsDuplicateForm({ ticket }: { ticket: TicketLinkCandidate }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const review = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [original, setOriginal] = useState<TicketLinkCandidate>();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (original) review.current?.focus();
  }, [original]);

  function show() {
    setOpen(true);
    setOriginal(undefined);
    setError(undefined);
    dialog.current?.showModal();
  }

  function confirm() {
    if (!original || pending) return;
    setError(undefined);
    const data = new FormData();
    data.set('ticket_id', String(ticket.id));
    data.set('original_ticket_id', String(original.id));
    startTransition(async () => {
      try {
        const result = await markAsDuplicate(data);
        if (result.error) {
          setError(result.error);
          return;
        }
        dialog.current?.close();
      } catch {
        setError('Could not mark this ticket as a duplicate. Try again.');
      }
    });
  }

  return (
    <>
      <TicketActionButton title="Mark as Duplicate" onAction={show} />
      <dialog
        ref={dialog}
        aria-labelledby="mark-duplicate-heading"
        onCancel={(event) => { if (pending) event.preventDefault(); }}
        onClose={() => setOpen(false)}
        className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-lg border border-gray-200 bg-white p-0 text-gray-900 shadow-xl backdrop:bg-gray-900/45"
        data-testid="mark-duplicate-form"
      >
        <header className="border-b border-gray-200 px-5 py-4">
          <h2 id="mark-duplicate-heading" className="text-lg font-semibold">Mark as duplicate</h2>
        </header>
        <div className="space-y-4 px-5 py-4 text-sm">
          <div className="rounded-md border border-gray-200 p-3">
            <p className="mb-1 text-xs font-semibold text-gray-700">This ticket will be closed</p>
            <TicketLookupSummary ticket={ticket} />
          </div>
          {original ? (
            <div ref={review} tabIndex={-1}>
              <div className="rounded-md border border-blue-200 bg-blue-50 p-3" data-testid="duplicate-original-ticket">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-blue-800">Original ticket</p>
                  <button type="button" disabled={pending}
                    aria-label="Clear original ticket"
                    className="rounded text-xs font-medium text-blue-700 underline hover:text-blue-900 focus-visible:outline-2 focus-visible:outline-blue-600"
                    onClick={() => {
                      setOriginal(undefined);
                      setError(undefined);
                    }}>
                    Clear
                  </button>
                </div>
                <TicketLookupSummary ticket={original} />
              </div>
            </div>
          ) : open && (
            <TicketLookup ticketId={ticket.id} kind="original" onSelect={setOriginal} />
          )}
          {error && <p role="alert" className="text-red-700">{error}</p>}
        </div>
        <footer className="flex justify-end gap-2 border-t border-gray-200 px-5 py-4">
          <button type="button" disabled={pending} className={ticketLookupButtonClass} onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="button" disabled={!original || pending} onClick={confirm}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            {pending ? 'Closing…' : 'Close as duplicate'}
          </button>
        </footer>
      </dialog>
    </>
  );
}
