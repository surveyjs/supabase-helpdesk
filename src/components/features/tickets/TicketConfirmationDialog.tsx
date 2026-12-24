'use client';

import { useId, type RefObject } from 'react';
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/Dialog';

export function TicketConfirmationDialog({
  dialogRef,
  title,
  confirmLabel,
  description,
  isPending,
  onConfirm,
  confirmTestId,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  title: string;
  confirmLabel: string;
  description: string;
  isPending: boolean;
  onConfirm: (formData: FormData) => void;
  confirmTestId?: string;
}) {
  const id = useId();

  return (
    <Dialog
      ref={dialogRef}
      role="alertdialog"
      aria-labelledby={`${id}-heading`}
      aria-describedby={`${id}-description`}
    >
      <form
        action={(formData) => {
          if (isPending || !dialogRef.current?.open) return;
          dialogRef.current.close();
          onConfirm(formData);
        }}
      >
        <DialogHeader>
          <DialogTitle id={`${id}-heading`}>
            {title}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <p id={`${id}-description`} className="text-sm text-gray-700">
            {description}
          </p>
        </DialogBody>
        <DialogFooter>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            className="rounded bg-gray-100 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-200 focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isPending}
            className="rounded bg-red-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-800 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50"
            data-testid={confirmTestId}
          >
            {confirmLabel}
          </button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
