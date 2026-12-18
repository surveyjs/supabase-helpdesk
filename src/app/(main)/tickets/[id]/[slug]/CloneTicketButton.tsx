'use client';

import { useRouter } from 'next/navigation';
import { TicketActionButton } from './TicketActionButton';

/**
 * Opens the create-ticket page prefilled as a clone of this ticket. Nothing is
 * written until the agent submits that form; cancelling returns to this ticket.
 */
export function CloneTicketButton({ ticketId }: { ticketId: number }) {
  const router = useRouter();
  return <TicketActionButton title="Clone" onAction={() => router.push(`/tickets/new?clone_from=${ticketId}`)} />;
}
