'use client';

import { createContext, useActionState, useContext, type ReactNode } from 'react';
import { assignToMe } from '@/lib/actions/agent';

type AssignmentFeedback = { message?: string; error?: string };

const AssignmentContext = createContext<{ action: (data: FormData) => void; pending: boolean } | null>(null);

async function claimTicket(_: AssignmentFeedback, data: FormData): Promise<AssignmentFeedback> {
  const ticketId = Number(data.get('ticket_id'));
  try {
    const result = await assignToMe(ticketId);
    return result.error ? { error: result.error } : { message: `Ticket #${ticketId} assigned to you.` };
  } catch {
    return { error: 'Could not assign this ticket. Try again.' };
  }
}

export function DashboardSelfAssignment({
  className,
  toolbar,
  children,
}: {
  className: string;
  toolbar: ReactNode;
  children: ReactNode;
}) {
  const [feedback, action, pending] = useActionState(claimTicket, {});

  return (
    <AssignmentContext.Provider value={{ action, pending }}>
      <div className={className}>
        {toolbar}
        <div role="status" className="text-sm text-green-800">
          {!pending && feedback.message && (
            <p className="mb-3 rounded-md border border-green-200 bg-green-50 px-3 py-2">{feedback.message}</p>
          )}
        </div>
        {!pending && feedback.error && (
          <p role="alert" className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
            {feedback.error}
          </p>
        )}
        {children}
      </div>
    </AssignmentContext.Provider>
  );
}

export function AssignToMeButton({ ticketId }: { ticketId: number }) {
  const assignment = useContext(AssignmentContext);

  return (
    <form action={assignment?.action} className="inline-flex">
      <input type="hidden" name="ticket_id" value={ticketId} />
      <button
        type="submit"
        disabled={!assignment || assignment.pending}
        className="whitespace-nowrap rounded border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50 pointer-coarse:min-h-11 lg:px-3 lg:pointer-fine:min-h-8"
      >
        Assign to me
      </button>
    </form>
  );
}
