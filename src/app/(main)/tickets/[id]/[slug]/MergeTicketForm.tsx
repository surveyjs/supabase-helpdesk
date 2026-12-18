'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { mergeTickets, type TicketLinkCandidate } from '@/lib/actions/merge';
import { MarkdownEditor } from '@/components/features/tickets/MarkdownEditor';
import { TicketActionButton } from './TicketActionButton';
import { TicketLookup, TicketLookupSummary, ticketLookupButtonClass } from './TicketLookup';

const MAX_MERGE_NOTE_LENGTH = 4000;
export function MergeTicketForm({ ticket }: { ticket: TicketLinkCandidate }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const clearDestinationButton = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [destination, setDestination] = useState<TicketLinkCandidate>();
  const [review, setReview] = useState(false);
  const [includeRecipients, setIncludeRecipients] = useState(false);
  const [note, setNote] = useState('');
  const [visibility, setVisibility] = useState('private');
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const noteTooLong = note.length > MAX_MERGE_NOTE_LENGTH;

  useEffect(() => {
    if (review) reviewHeading.current?.focus();
    else if (destination) clearDestinationButton.current?.focus();
  }, [destination, review]);

  const eligible = destination && (
    !ticket.isPrivate || (destination.isPrivate && destination.ownerId === ticket.ownerId)
  );

  function open() {
    setIsOpen(true);
    setDestination(undefined);
    setReview(false);
    setIncludeRecipients(false);
    setNote('');
    setVisibility('private');
    setError(undefined);
    dialog.current?.showModal();
  }

  function confirm() {
    if (pending || !destination || !eligible || noteTooLong) return;
    setError(undefined);
    const data = new FormData();
    data.set('primary_id', String(destination.id));
    data.set('secondary_id', String(ticket.id));
    if (includeRecipients) data.set('include_recipients', 'on');
    data.set('note', note);
    data.set('note_visibility', visibility);
    startTransition(async () => {
      try {
        const result = await mergeTickets(data);
        if (result.error) {
          setError(result.error);
          return;
        }
        dialog.current?.close();
      } catch {
        setError('Could not merge these tickets. Try again.');
      }
    });
  }

  return (
    <>
      <TicketActionButton title="Merge into…" onAction={open} />
      <dialog
        ref={dialog}
        aria-labelledby="merge-tickets-heading"
        onClose={() => setIsOpen(false)}
        onCancel={(event) => { if (pending) event.preventDefault(); }}
        className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-lg border border-gray-200 bg-white p-0 text-gray-900 shadow-xl backdrop:bg-gray-900/45"
        data-testid="merge-ticket-form"
      >
        <header className="border-b border-gray-200 px-5 py-4">
          <h2 id="merge-tickets-heading" ref={reviewHeading} tabIndex={-1} className="text-lg font-semibold">
            {review ? 'Review ticket merge' : 'Merge into another ticket'}
          </h2>
        </header>
        <div className="space-y-4 px-5 py-4 text-sm">
          <div className="rounded-md border border-gray-200 p-3" data-testid="merge-source-ticket">
            <p className="mb-1 text-xs font-semibold text-gray-700">This ticket will be closed</p>
            <TicketLookupSummary ticket={ticket} />
          </div>
          {destination && (
            <div className="rounded-md border border-blue-200 bg-blue-50 p-3" data-testid="merge-destination-ticket">
              <div className="mb-1 flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-blue-800">Destination ticket</p>
                {!review && (
                  <button
                    ref={clearDestinationButton}
                    type="button"
                    className="rounded text-xs font-medium text-blue-700 underline hover:text-blue-900 focus-visible:outline-2 focus-visible:outline-blue-600"
                    aria-label="Clear destination ticket"
                    onClick={() => {
                      setDestination(undefined);
                      setError(undefined);
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
              <TicketLookupSummary ticket={destination} />
            </div>
          )}
          {!review && (
            <>
              {isOpen && !destination && (
                <TicketLookup ticketId={ticket.id} kind="destination" onSelect={setDestination} />
              )}
              <label className="flex items-start gap-2">
                <input type="checkbox" className="form-checkbox mt-0.5 shrink-0" checked={includeRecipients}
                  onChange={(event) => setIncludeRecipients(event.target.checked)} />
                Add this ticket’s contact and followers to the destination ticket’s followers
              </label>
              {destination && !eligible && <p role="alert" className="text-red-700">Private tickets can only be moved into a private ticket with the same owner.</p>}
            </>
          )}
          {review && destination && (
            <>
              {includeRecipients && (
                <p className="text-gray-600">This ticket’s contact and followers will be added to the destination ticket’s followers.</p>
              )}
              <div className="space-y-2">
                <label htmlFor="merge-note_md" className="block font-medium">Merge note</label>
                <div inert={pending}>
                  <MarkdownEditor
                    id="merge-note"
                    name="note"
                    defaultValue={note}
                    onValueChange={setNote}
                    maxLength={MAX_MERGE_NOTE_LENGTH}
                    compact
                    maxHeightPx={300}
                    viewMode="editor"
                    placeholder="Add context to the merge note (optional)"
                  />
                </div>
                {noteTooLong && (
                  <p role="alert" className="text-xs text-red-700">
                    Merge notes can be up to {MAX_MERGE_NOTE_LENGTH.toLocaleString('en-US')} characters.
                  </p>
                )}
                <label className="flex items-center gap-2">
                  <span>Note visibility</span>
                  <select className="form-select" value={visibility} disabled={pending}
                    onChange={(event) => setVisibility(event.target.value)}>
                    <option value="private">Private note</option>
                    <option value="public">Public note</option>
                  </select>
                </label>
              </div>
              <p className="rounded-md bg-amber-50 p-3 text-amber-900">
                Messages and attachments from #{ticket.id} will move to #{destination.id}. This action cannot be undone.
              </p>
              {error && <p role="alert" className="text-red-700">{error}</p>}
            </>
          )}
        </div>
        <footer className="flex justify-end gap-2 border-t border-gray-200 px-5 py-4">
          <button type="button" disabled={pending} className={ticketLookupButtonClass}
            onClick={() => review ? setReview(false) : dialog.current?.close()}>
            {review ? 'Back' : 'Cancel'}
          </button>
          {review ? (
            <button type="button" disabled={pending || noteTooLong} onClick={confirm}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
              {pending ? 'Merging…' : 'Merge tickets'}
            </button>
          ) : (
            <button type="button" disabled={!eligible} onClick={() => setReview(true)}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
              Continue
            </button>
          )}
        </footer>
      </dialog>
    </>
  );
}
