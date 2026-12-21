'use client';

import { useId, useRef, useState, useTransition, type RefObject } from 'react';
import { useBulkSelect } from './BulkSelectProvider';
import {
  bulkChangeStatus,
  bulkAssign,
  bulkUnassign,
  bulkAddTags,
  bulkRemoveTags,
  bulkSetSeverity,
  bulkDelete,
} from '@/lib/actions/bulk';

interface Agent {
  id: string;
  display_name: string | null;
  email: string;
}

interface Tag {
  id: string;
  name: string;
  color: string;
}

function BulkConfirmationDialog({
  dialogRef,
  count,
  verb,
  description,
  isPending,
  onConfirm,
  confirmTestId,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  count: number;
  verb: 'Close' | 'Delete';
  description: string;
  isPending: boolean;
  onConfirm: (formData: FormData) => void;
  confirmTestId?: string;
}) {
  const id = useId();
  const ticketLabel = count === 1 ? 'ticket' : 'tickets';

  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-labelledby={`${id}-heading`}
      aria-describedby={`${id}-description`}
      className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md rounded-lg border border-gray-200 bg-white text-gray-900 shadow-xl backdrop:bg-gray-900/45"
    >
      <form
        action={(formData) => {
          if (isPending || !dialogRef.current?.open) return;
          dialogRef.current.close();
          onConfirm(formData);
        }}
      >
        <div className="border-b border-gray-200 px-5 py-4">
          <h2 id={`${id}-heading`} className="text-lg font-semibold">
            {verb} {count} {ticketLabel}?
          </h2>
        </div>
        <p id={`${id}-description`} className="px-5 py-4 text-sm text-gray-700">
          {description}
        </p>
        <div className="flex justify-end gap-2 px-5 pb-5">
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
            {verb} {ticketLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function BulkActionToolbar({
  agents,
  tags,
  isAdmin,
}: {
  agents: Agent[];
  tags: Tag[];
  isAdmin: boolean;
}) {
  const { selectedIds, clearSelection } = useBulkSelect();
  const [isPending, startTransition] = useTransition();
  const [activeAction, setActiveAction] = useState<string | null>(null);
  const closeDialogRef = useRef<HTMLDialogElement>(null);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);

  const count = selectedIds.size;
  if (count === 0) return null;

  const ticketIdsJson = JSON.stringify(Array.from(selectedIds));

  function handleAction(action: (formData: FormData) => Promise<void>, formData: FormData) {
    startTransition(async () => {
      await action(formData);
      clearSelection();
      setActiveAction(null);
    });
  }

  return (
    <div
      className="bg-blue-50 border border-blue-200 rounded-lg p-3 mb-4 flex flex-wrap items-center gap-2"
      data-testid="bulk-action-toolbar"
    >
      <span className="text-sm font-medium text-blue-800">
        {count} ticket{count !== 1 ? 's' : ''} selected
      </span>

      <button
        type="button"
        disabled={isPending}
        className="px-3 py-1 text-xs rounded bg-gray-100 text-gray-700 hover:bg-gray-200 disabled:opacity-50"
        data-testid="bulk-close-btn"
        aria-haspopup="dialog"
        onClick={() => closeDialogRef.current?.showModal()}
      >
        Close
      </button>
      <BulkConfirmationDialog
        dialogRef={closeDialogRef}
        count={count}
        verb="Close"
        description={count === 1 ? 'The selected ticket will be marked as Closed.' : 'The selected tickets will be marked as Closed.'}
        isPending={isPending}
        onConfirm={(fd) => {
          fd.append('ticket_ids', ticketIdsJson);
          fd.append('new_status', 'closed');
          handleAction(bulkChangeStatus, fd);
        }}
      />

      {/* Change Status */}
      {activeAction === 'status' ? (
        <form
          onSubmit={(event) => {
            if (new FormData(event.currentTarget).get('new_status') !== 'closed') return;
            event.preventDefault();
            closeDialogRef.current?.showModal();
          }}
          action={(fd) => {
            fd.append('ticket_ids', ticketIdsJson);
            handleAction(bulkChangeStatus, fd);
          }}
          className="flex gap-1"
        >
          <select
            name="new_status"
            className="text-xs form-select"
            data-testid="bulk-status-select"
          >
            <option value="open">Open</option>
            <option value="pending">Pending</option>
            <option value="closed">Closed</option>
          </select>
          <button
            type="submit"
            disabled={isPending}
            className="px-2 h-[36px] text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
          >
            Apply
          </button>
          <button
            type="button"
            onClick={() => setActiveAction(null)}
            className="h-[36px] text-xs text-gray-500"
          >
            ×
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setActiveAction('status')}
          className="px-3 py-1 text-xs rounded bg-gray-100 text-gray-700 hover:bg-gray-200"
          data-testid="bulk-change-status-btn"
        >
          Change Status
        </button>
      )}

      {/* Assign */}
      {activeAction === 'assign' ? (
        <form
          action={(fd) => {
            fd.append('ticket_ids', ticketIdsJson);
            handleAction(bulkAssign, fd);
          }}
          className="flex gap-1"
        >
          <select
            name="agent_id"
            className="text-xs form-select"
            data-testid="bulk-assign-select"
          >
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.display_name ?? 'Agent'} ({a.email})
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={isPending}
            className="px-2 h-[36px] text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
          >
            Assign
          </button>
          <button
            type="button"
            onClick={() => setActiveAction(null)}
            className="h-[36px] text-xs text-gray-500"
          >
            ×
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setActiveAction('assign')}
          className="px-3 py-1 text-xs rounded bg-gray-100 text-gray-700 hover:bg-gray-200"
          data-testid="bulk-assign-btn"
        >
          Assign
        </button>
      )}

      {/* Unassign */}
      <form
        action={(fd) => {
          fd.append('ticket_ids', ticketIdsJson);
          handleAction(bulkUnassign, fd);
        }}
      >
        <button
          type="submit"
          disabled={isPending}
          className="px-3 py-1 text-xs rounded bg-gray-100 text-gray-700 hover:bg-gray-200 disabled:opacity-50"
          data-testid="bulk-unassign-btn"
        >
          Unassign
        </button>
      </form>

      {/* Add Tags */}
      {tags.length > 0 && (
        activeAction === 'addTags' ? (
          <form
            action={(fd) => {
              fd.append('ticket_ids', ticketIdsJson);
              const selected = Array.from(
                document.querySelectorAll<HTMLInputElement>('[data-testid="bulk-add-tag-checkbox"]:checked'),
              ).map((el) => el.value);
              fd.append('tag_ids', JSON.stringify(selected));
              handleAction(bulkAddTags, fd);
            }}
            className="flex gap-1 flex-wrap items-center"
          >
            {tags.map((tag) => (
              <label key={tag.id} className="inline-flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  value={tag.id}
                  data-testid="bulk-add-tag-checkbox"
                  className="form-checkbox h-3 w-3"
                />
                {tag.name}
              </label>
            ))}
            <button
              type="submit"
              disabled={isPending}
              className="px-2 h-[36px] text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
            >
              Add
            </button>
            <button
              type="button"
              onClick={() => setActiveAction(null)}
              className="h-[36px] text-xs text-gray-500"
            >
              ×
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setActiveAction('addTags')}
            className="px-3 py-1 text-xs rounded bg-gray-100 text-gray-700 hover:bg-gray-200"
            data-testid="bulk-add-tags-btn"
          >
            Add Tags
          </button>
        )
      )}

      {/* Remove Tags */}
      {tags.length > 0 && (
        activeAction === 'removeTags' ? (
          <form
            action={(fd) => {
              fd.append('ticket_ids', ticketIdsJson);
              const selected = Array.from(
                document.querySelectorAll<HTMLInputElement>('[data-testid="bulk-remove-tag-checkbox"]:checked'),
              ).map((el) => el.value);
              fd.append('tag_ids', JSON.stringify(selected));
              handleAction(bulkRemoveTags, fd);
            }}
            className="flex gap-1 flex-wrap items-center"
          >
            {tags.map((tag) => (
              <label key={tag.id} className="inline-flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  value={tag.id}
                  data-testid="bulk-remove-tag-checkbox"
                  className="form-checkbox h-3 w-3"
                />
                {tag.name}
              </label>
            ))}
            <button
              type="submit"
              disabled={isPending}
              className="px-2 h-[36px] text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
            >
              Remove
            </button>
            <button
              type="button"
              onClick={() => setActiveAction(null)}
              className="h-[36px] text-xs text-gray-500"
            >
              ×
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setActiveAction('removeTags')}
            className="px-3 py-1 text-xs rounded bg-gray-100 text-gray-700 hover:bg-gray-200"
            data-testid="bulk-remove-tags-btn"
          >
            Remove Tags
          </button>
        )
      )}

      {/* Set Severity */}
      {activeAction === 'severity' ? (
        <form
          action={(fd) => {
            fd.append('ticket_ids', ticketIdsJson);
            handleAction(bulkSetSeverity, fd);
          }}
          className="flex gap-1"
        >
          <select
            name="new_severity"
            className="text-xs form-select"
            data-testid="bulk-severity-select"
          >
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="critical">Critical</option>
          </select>
          <button
            type="submit"
            disabled={isPending}
            className="px-2 h-[36px] text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
          >
            Set
          </button>
          <button
            type="button"
            onClick={() => setActiveAction(null)}
            className="h-[36px] text-xs text-gray-500"
          >
            ×
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setActiveAction('severity')}
          className="px-3 py-1 text-xs rounded bg-gray-100 text-gray-700 hover:bg-gray-200"
          data-testid="bulk-set-severity-btn"
        >
          Set Severity
        </button>
      )}

      {/* Delete (admin only) */}
      {isAdmin && (
        <>
          <button
            type="button"
            disabled={isPending}
            aria-haspopup="dialog"
            onClick={() => deleteDialogRef.current?.showModal()}
            className="px-3 py-1 text-xs rounded bg-red-100 text-red-700 hover:bg-red-200 disabled:opacity-50"
            data-testid="bulk-delete-btn"
          >
            Delete
          </button>
          <BulkConfirmationDialog
            dialogRef={deleteDialogRef}
            count={count}
            verb="Delete"
            description="This action cannot be undone. Closed tickets and tickets referenced by duplicates or merged tickets will be skipped."
            isPending={isPending}
            confirmTestId="bulk-delete-confirm-btn"
            onConfirm={(fd) => {
              fd.append('ticket_ids', ticketIdsJson);
              handleAction(bulkDelete, fd);
            }}
          />
        </>
      )}

      {/* Clear selection */}
      <button
        type="button"
        onClick={clearSelection}
        className="px-3 py-1 text-xs text-gray-500 hover:text-gray-700 ml-auto"
        data-testid="bulk-clear-selection"
      >
        Clear selection
      </button>
    </div>
  );
}
