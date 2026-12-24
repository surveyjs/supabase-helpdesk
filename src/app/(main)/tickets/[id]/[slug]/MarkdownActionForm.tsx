'use client';

import { useActionState, useEffect, useRef, useState, type ReactNode } from 'react';
import type { TicketActionState } from '@/lib/actions/tickets';
import { MarkdownEditor } from '@/components/features/tickets/MarkdownEditor';
import { uploadInlineImageFromEditor } from '@/components/features/tickets/inlineImageUpload';
import { uploadInlineAttachmentFromEditor } from '@/components/features/tickets/inlineAttachmentUpload';

const initialState: TicketActionState = {};

export type EditorViewMode = 'both' | 'preview' | 'editor';

type ServerAction = (
  state: TicketActionState,
  formData: FormData,
) => TicketActionState | Promise<TicketActionState>;

export type MarkdownActionFormProps = {
  action: ServerAction;
  hiddenFields?: ReactNode;
  defaultBody?: string;
  placeholder?: string;
  compact?: boolean;
  editorViewMode?: EditorViewMode;
  editorMinHeightPx?: number;
  editorMaxHeightPx?: number;
  extraToolbarPlugins?: string[];
  submitLabel: string;
  pendingLabel: string;
  onCancel?: () => void;
  cancelTestId?: string;
  variant?: 'primary' | 'amber';
  formClassName?: string;
  errorClassName?: string;
};

const SUBMIT_CLASS: Record<NonNullable<MarkdownActionFormProps['variant']>, string> = {
  primary:
    'px-3 py-1 text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50',
  amber:
    'px-3 py-1 text-xs rounded bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50',
};

export function MarkdownActionForm({
  action,
  hiddenFields,
  defaultBody,
  placeholder,
  compact = false,
  editorViewMode = 'both',
  editorMinHeightPx,
  editorMaxHeightPx,
  extraToolbarPlugins,
  submitLabel,
  pendingLabel,
  onCancel,
  cancelTestId,
  variant = 'primary',
  formClassName = 'space-y-2',
  errorClassName = 'p-2 rounded bg-red-50 border border-red-200 text-red-700 text-xs',
}: MarkdownActionFormProps) {
  const [state, formAction, pending] = useActionState(action, initialState);

  // Each submit returns a new state object. After a successful one, remount
  // the editor so it starts empty: React's form reset doesn't reach the
  // editor's own state, and forms that stay open after submitting (the
  // internal note form) kept the posted text (#147).
  const [editorKey, setEditorKey] = useState(0);
  const [handledState, setHandledState] = useState(state);
  if (state !== handledState) {
    setHandledState(state);
    const failed = Boolean(state.error)
      || Boolean(state.fieldErrors && Object.keys(state.fieldErrors).length > 0);
    if (!failed) setEditorKey((key) => key + 1);
  }

  // After a successful submission (pending false, no error/fieldErrors after a
  // submit-in-flight), collapse the composer back to its trigger.
  const wasPendingRef = useRef(false);
  useEffect(() => {
    if (wasPendingRef.current && !pending) {
      wasPendingRef.current = false;
      const hasError = Boolean(state.error);
      const hasFieldErrors =
        state.fieldErrors && Object.keys(state.fieldErrors).length > 0;
      if (!hasError && !hasFieldErrors) {
        onCancel?.();
      }
    }
    if (pending) {
      wasPendingRef.current = true;
    }
  }, [pending, state, onCancel]);

  return (
    <form action={formAction} className={formClassName}>
      {hiddenFields}
      {state.error && (
        <div role="alert" className={errorClassName}>
          {state.error}
        </div>
      )}
      <MarkdownEditor
        key={editorKey}
        name="body"
        required
        maxLength={50000}
        placeholder={placeholder}
        defaultValue={defaultBody}
        compact={compact}
        viewMode={editorViewMode}
        minHeightPx={editorMinHeightPx}
        maxHeightPx={editorMaxHeightPx}
        onImageUpload={uploadInlineImageFromEditor}
        onAttachmentUpload={uploadInlineAttachmentFromEditor}
        extraToolbarPlugins={extraToolbarPlugins}
      />
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={pending}
          className={SUBMIT_CLASS[variant]}
        >
          {pending ? pendingLabel : submitLabel}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            data-testid={cancelTestId}
            className="px-3 py-1 text-xs rounded bg-gray-100 text-gray-700 hover:bg-gray-200"
          >
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
