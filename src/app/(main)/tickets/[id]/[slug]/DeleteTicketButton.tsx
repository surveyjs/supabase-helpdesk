'use client';

import { useRef, useTransition } from 'react';
import { deleteTicket } from '@/lib/actions/delete-ticket';
import { TicketConfirmationDialog } from '@/components/features/tickets/TicketConfirmationDialog';
import { TicketActionButton } from './TicketActionButton';

export function DeleteTicketButton({ ticketId }: { ticketId: number }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [isPending, startTransition] = useTransition();

  return (
    <>
      <div data-testid="delete-ticket-btn">
        <TicketActionButton
          title="Delete Ticket"
          onAction={() => { if (!isPending) dialogRef.current?.showModal(); }}
          style="alert"
        />
      </div>
      <TicketConfirmationDialog
        dialogRef={dialogRef}
        title={`Delete ticket #${ticketId}?`}
        description="This action cannot be undone. Tickets referenced by duplicates or merged tickets cannot be deleted."
        confirmLabel="Delete ticket"
        confirmTestId="delete-confirm-btn"
        isPending={isPending}
        onConfirm={(formData) => {
          formData.set('ticket_id', String(ticketId));
          startTransition(async () => { await deleteTicket(formData); });
        }}
      />
    </>
  );
}
