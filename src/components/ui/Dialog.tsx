import type { ComponentProps, ReactNode } from 'react';

/**
 * Shared modal shell for native <dialog> elements. Presentational only: the
 * caller keeps the ref and opens it with showModal(), so focus handling,
 * Escape (onCancel) and close (onClose) stay with the feature that owns them.
 * Colours come from the gray/blue scales, which Admin > Appearance recolours.
 */

const SIZES = {
  md: 'max-w-md',
  xl: 'max-w-xl',
} as const;

export function Dialog({
  size = 'md',
  className = '',
  ...props
}: ComponentProps<'dialog'> & { size?: keyof typeof SIZES }) {
  return (
    <dialog
      {...props}
      className={`fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto rounded-lg border border-gray-200 bg-white p-0 text-gray-900 shadow-xl backdrop:bg-gray-900/45 ${SIZES[size]} ${className}`}
    />
  );
}

/** Title row; pass onClose to add an × button. */
export function DialogHeader({
  children,
  onClose,
  closeDisabled,
}: {
  children: ReactNode;
  onClose?: () => void;
  closeDisabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-gray-200 px-5 py-4">
      {children}
      {onClose && (
        <button
          type="button"
          aria-label="Close"
          disabled={closeDisabled}
          onClick={onClose}
          className="rounded p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-2 focus-visible:outline-blue-600"
        >
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-5" aria-hidden="true">
            <path d="m6 6 8 8m0-8-8 8" strokeLinecap="round" />
          </svg>
        </button>
      )}
    </div>
  );
}

/** The dialog's heading; give it the id the dialog's aria-labelledby names. */
export function DialogTitle({ className = '', ...props }: ComponentProps<'h2'>) {
  return <h2 {...props} className={`text-lg font-semibold ${className}`} />;
}

export function DialogBody({ className = '', ...props }: ComponentProps<'div'>) {
  return <div {...props} className={`px-5 py-4 ${className}`} />;
}

/** Action row, right-aligned: secondary action first, primary last. */
export function DialogFooter({ className = '', ...props }: ComponentProps<'div'>) {
  return <div {...props} className={`flex justify-end gap-2 border-t border-gray-200 px-5 py-4 ${className}`} />;
}
