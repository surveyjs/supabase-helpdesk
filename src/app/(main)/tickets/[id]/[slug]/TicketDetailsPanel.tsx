import type { ReactNode } from 'react';

export function TicketDetailsPanel({ children }: { children: ReactNode }) {
  return (
    <aside
      className="w-full flex-shrink-0 lg:sticky lg:top-4 lg:w-[400px] lg:min-w-[400px] lg:max-w-[400px] lg:self-start"
      data-testid="ticket-sidebar"
      aria-label="Ticket details"
    >
      {children}
    </aside>
  );
}
