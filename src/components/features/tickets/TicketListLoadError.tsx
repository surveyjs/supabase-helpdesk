'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';

export function TicketListLoadError() {
  const router = useRouter();
  const [isRetrying, startTransition] = useTransition();

  return (
    <div className="py-12 text-center">
      <p role="alert" className="text-lg font-medium text-gray-900">
        Couldn’t load the ticket list
      </p>
      <button
        type="button"
        disabled={isRetrying}
        onClick={() => startTransition(() => router.refresh())}
        className="mt-4 rounded bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50"
      >
        {isRetrying ? 'Retrying…' : 'Try again'}
      </button>
    </div>
  );
}
