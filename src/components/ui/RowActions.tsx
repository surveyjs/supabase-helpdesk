import type { ReactNode } from 'react';

export function RowActions({ id, label, align = 'end', children }: {
  id: string;
  label: string;
  align?: 'start' | 'end';
  children: ReactNode;
}) {
  const position = align === 'start'
    ? 'justify-self-start [position-area:bottom_span-right]'
    : 'justify-self-end [position-area:bottom_span-left]';
  return (
    <>
      <button
        type="button"
        popoverTarget={id}
        aria-label={label}
        className="inline-flex size-9 items-center justify-center rounded text-gray-600 hover:bg-gray-100 focus-visible:outline-2 focus-visible:outline-blue-600"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className="size-5">
          <circle cx="5" cy="12" r="1.5" />
          <circle cx="12" cy="12" r="1.5" />
          <circle cx="19" cy="12" r="1.5" />
        </svg>
      </button>
      <div
        id={id}
        popover="auto"
        className={`inset-auto m-0 min-w-32 rounded-md border border-gray-200 bg-white p-1 shadow-lg [position-try-fallbacks:flip-block,flip-inline] ${position}`}
      >
        {children}
      </div>
    </>
  );
}

export function RowActionSubmit({ children, destructive = false }: { children: ReactNode; destructive?: boolean }) {
  return (
    <button
      type="submit"
      className={`block w-full rounded px-3 py-2 text-left text-sm hover:bg-gray-100 focus-visible:outline-2 focus-visible:outline-blue-600 ${destructive ? 'text-red-700' : 'text-gray-700'}`}
    >
      {children}
    </button>
  );
}
