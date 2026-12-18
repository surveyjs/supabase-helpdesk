'use client';

import { useEffect, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { createSavedViewReturnId, deleteSavedView, renameSavedView, setAgentActiveView, updateSavedViewDefinition } from '@/lib/actions/saved-views';
import { ViewsFiltersCollapsible } from './ViewsFiltersCollapsible';
import { AGENT_FILTERS_HIDDEN_COOKIE } from './agent-filters-cookie';
import styles from './AgentFiltersLayout.module.css';

type FilterProps = Omit<ComponentProps<typeof ViewsFiltersCollapsible>, 'className'> & {
  savedViews: Array<{ id: string; name: string }>;
};

function rememberFiltersHidden(next: boolean) {
  document.cookie = `${AGENT_FILTERS_HIDDEN_COOKIE}=${next ? '1' : '0'}; path=/; max-age=31536000; samesite=lax`;
}

/**
 * The filters sit above the list on smaller screens and beside it from xl.
 * The toolbar stays above the panel and list in both states.
 * The choice is kept in a cookie, read on the server, so there is no flash.
 */
export function AgentFiltersLayout({
  initialHidden,
  hasViewChanges,
  searchOverride,
  activeViewName,
  filterProps,
  searchControls,
  children,
}: {
  initialHidden: boolean;
  hasViewChanges: boolean;
  searchOverride?: string;
  activeViewName: string;
  filterProps: FilterProps;
  searchControls: ReactNode;
  children: ReactNode;
}) {
  const { savedViews, ...filterPanelProps } = filterProps;
  const [hidden, setHidden] = useState(initialHidden);
  const router = useRouter();
  const [isRenaming, setIsRenaming] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const actionsButtonRef = useRef<HTMLButtonElement>(null);
  const renameDialogRef = useRef<HTMLDialogElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const deleteCancelRef = useRef<HTMLButtonElement>(null);
  const [newViewName, setNewViewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [viewError, setViewError] = useState<string | null>(null);
  const isConfirmingDelete = deleteTarget !== null;

  useEffect(() => {
    if (!actionsOpen) return;

    function closeOutside(event: PointerEvent) {
      if (!actionsRef.current?.contains(event.target as Node)) setActionsOpen(false);
    }
    function closeWithEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setActionsOpen(false);
      actionsButtonRef.current?.focus();
    }

    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeWithEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeWithEscape);
    };
  }, [actionsOpen]);

  useEffect(() => {
    const dialog = renameDialogRef.current;
    const trigger = actionsButtonRef.current;
    if (!isRenaming || !dialog) return;

    dialog.showModal();
    renameInputRef.current?.focus();
    renameInputRef.current?.select();
    return () => {
      dialog.close();
      trigger?.focus();
    };
  }, [isRenaming]);

  useEffect(() => {
    const dialog = deleteDialogRef.current;
    const trigger = actionsButtonRef.current;
    if (!isConfirmingDelete || !dialog) return;

    dialog.showModal();
    deleteCancelRef.current?.focus();
    return () => {
      dialog.close();
      trigger?.focus();
    };
  }, [isConfirmingDelete]);

  function cancelDeleteView() {
    setDeleteTarget(null);
    setViewError(null);
  }

  function setHiddenAndRemember(next: boolean) {
    setHidden(next);
    if (!next) {
      closeEditor();
      setActionsOpen(false);
      setDeleteTarget(null);
    }
    rememberFiltersHidden(next);
  }

  function selectView(viewId: string | null) {
    closeEditor();
    setActionsOpen(false);
    setDeleteTarget(null);
    void setAgentActiveView(viewId)
      .catch((err) => { console.error('setAgentActiveView failed', err); })
      .finally(() => {
        router.push(viewId ? `/agent?view=${viewId}` : '/agent');
      });
  }

  function closeEditor() {
    setIsRenaming(false);
    setNewViewName('');
    setViewError(null);
  }

  async function handleRenameView(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = newViewName.trim();
    const viewId = filterProps.activeViewId;
    if (!name || !viewId || busy) return;

    setBusy(true);
    setViewError(null);
    const data = new FormData();
    data.set('view_id', viewId);
    data.set('name', name);
    try {
      await renameSavedView(data);
      closeEditor();
    } catch (error) {
      console.error('Renaming the view failed', error);
      setViewError('Could not rename the view. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateView() {
    if (busy) return;

    setBusy(true);
    setViewError(null);
    setActionsOpen(false);
    const definition = filterProps.activeDefinition;
    try {
      const { id } = await createSavedViewReturnId({
        type: hasViewChanges ? 'json' : definition.type,
        prompt: !hasViewChanges && definition.type === 'ai' ? definition.prompt : undefined,
        data: filterProps.initialData,
      });
      router.push('/agent?view=' + encodeURIComponent(id), { scroll: false });
    } catch (error) {
      console.error('Creating the view failed', error);
      setViewError('Could not create the view. Try again.');
    } finally {
      setBusy(false);
    }
  }

  function restoreSavedView() {
    const viewId = filterProps.activeViewId;
    if (!viewId) return;

    const params = new URLSearchParams({ view: viewId });
    if (searchOverride !== undefined) params.set('q', searchOverride);
    closeEditor();
    router.replace('/agent?' + params, { scroll: false });
  }

  async function handleUpdateView() {
    const viewId = filterProps.activeViewId;
    if (!viewId || !hasViewChanges || busy) return;

    setBusy(true);
    setViewError(null);
    try {
      await updateSavedViewDefinition({
        viewId,
        type: 'json',
        data: { ...filterProps.initialData, q: filterProps.activeDefinition.data.q },
      });
      restoreSavedView();
    } catch (error) {
      console.error('Updating the saved view failed', error);
      setViewError('Could not save changes to the view. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteView(viewId: string) {
    if (busy) return;

    setBusy(true);
    setViewError(null);
    const data = new FormData();
    data.set('view_id', viewId);
    try {
      await deleteSavedView(data);
      setDeleteTarget(null);
      if (filterProps.activeViewId === viewId) {
        router.push('/agent', { scroll: false });
      } else {
        router.refresh();
      }
    } catch (error) {
      console.error('Deleting a saved view failed', error);
      setViewError('Could not delete the view. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const views = [{ id: null as string | null, name: 'Default' }, ...savedViews];

  return (
    <div>
      {searchControls}

      {isRenaming && (
        <dialog
          ref={renameDialogRef}
          aria-labelledby="rename-view-heading"
          onCancel={(event) => {
            event.preventDefault();
            if (!busy) closeEditor();
          }}
          className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md rounded-lg border border-gray-200 bg-white text-gray-900 shadow-xl backdrop:bg-gray-900/45"
        >
          <form onSubmit={handleRenameView}>
            <div className="flex items-center justify-between gap-4 border-b border-gray-200 px-5 py-4">
              <h2 id="rename-view-heading" className="text-lg font-semibold">Rename view</h2>
              <button
                type="button"
                aria-label="Close"
                disabled={busy}
                onClick={closeEditor}
                className="rounded p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-5" aria-hidden="true">
                  <path d="m6 6 8 8m0-8-8 8" strokeLinecap="round" />
                </svg>
              </button>
            </div>
            <div className="px-5 py-4">
              <label htmlFor="rename-view-name" className="mb-2 block text-sm font-medium">View name</label>
              <input
                ref={renameInputRef}
                id="rename-view-name"
                className="form-input w-full"
                value={newViewName}
                onChange={(event) => setNewViewName(event.target.value)}
                maxLength={100}
                readOnly={busy}
                required
              />
              {viewError && <p role="alert" className="mt-2 text-sm text-red-700">{viewError}</p>}
            </div>
            <div className="flex justify-end gap-2 px-5 pb-5">
              <button
                type="button"
                onClick={closeEditor}
                disabled={busy}
                className="rounded bg-gray-100 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-200 focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || !newViewName.trim()}
                className="rounded bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50"
              >
                {busy ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        </dialog>
      )}

      {deleteTarget && (
        <dialog
          ref={deleteDialogRef}
          role="alertdialog"
          aria-labelledby="delete-view-heading"
          aria-describedby="delete-view-description"
          onCancel={(event) => {
            event.preventDefault();
            if (!busy) cancelDeleteView();
          }}
          className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md rounded-lg border border-gray-200 bg-white text-gray-900 shadow-xl backdrop:bg-gray-900/45"
        >
          <div className="flex items-center justify-between gap-4 border-b border-gray-200 px-5 py-4">
            <h2 id="delete-view-heading" className="text-lg font-semibold">Delete view?</h2>
            <button
              type="button"
              aria-label="Close"
              disabled={busy}
              onClick={cancelDeleteView}
              className="rounded p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-5" aria-hidden="true">
                <path d="m6 6 8 8m0-8-8 8" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          <div className="px-5 py-4">
            <p id="delete-view-description" className="wrap-anywhere text-sm text-gray-700">
              Are you sure you want to delete “{deleteTarget.name}”?
            </p>
            {viewError && <p role="alert" className="mt-2 text-sm text-red-700">{viewError}</p>}
          </div>
          <div className="flex justify-end gap-2 px-5 pb-5">
            <button
              ref={deleteCancelRef}
              type="button"
              onClick={cancelDeleteView}
              disabled={busy}
              className="rounded bg-gray-100 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-200 focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDeleteView(deleteTarget.id)}
              className="rounded bg-gray-100 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-red-600 disabled:opacity-50"
            >
              {busy ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        </dialog>
      )}

      <div
        className="mb-4 flex flex-wrap items-center gap-2"
        role="toolbar"
        aria-label="Saved views"
        data-testid="quick-views-bar"
      >
        <button
          type="button"
          onClick={() => setHiddenAndRemember(!hidden)}
          className="inline-flex items-center gap-1.5 rounded border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          aria-expanded={!hidden}
          aria-controls={hidden ? undefined : 'agent-filters-panel'}
          data-testid="show-filters-btn"
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4" aria-hidden="true">
            <path fillRule="evenodd" d="M2.628 1.601C5.028 1.206 7.49 1 10 1s4.973.206 7.372.601a.75.75 0 01.628.74v2.288a2.25 2.25 0 01-.659 1.59l-4.682 4.683a2.25 2.25 0 00-.659 1.59v3.037c0 .684-.31 1.33-.844 1.757l-1.937 1.55A.75.75 0 018 18.25v-5.757a2.25 2.25 0 00-.659-1.591L2.659 6.22A2.25 2.25 0 012 4.629V2.34a.75.75 0 01.628-.74z" clipRule="evenodd" />
          </svg>
          Filters
        </button>
        <span aria-hidden="true" className="h-6 w-px bg-gray-200" />
        {views.map((v) => {
          const active = v.id === filterProps.activeViewId;
          const viewId = v.id;
          return (
            <span
              key={viewId ?? 'default'}
              className={active ? 'inline-flex items-stretch rounded bg-blue-600 text-white' : 'inline-flex'}
            >
              <button
                type="button"
                onClick={() => selectView(v.id)}
                aria-pressed={active}
                disabled={busy}
                className={`rounded px-3 py-1.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                  active
                    ? 'text-white'
                    : 'border border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
                }`}
                data-testid="quick-view-btn"
              >
                {v.name}
              </button>
              {active && viewId && (
                <div className="relative flex items-stretch" ref={actionsRef}>
                  <button
                    ref={actionsButtonRef}
                    type="button"
                    className="flex items-center rounded-r border-l border-white/30 px-2 text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600 focus-visible:outline-offset-2"
                    aria-label={'Actions for ' + v.name}
                    aria-expanded={actionsOpen}
                    aria-controls={actionsOpen ? 'active-view-actions' : undefined}
                    disabled={busy}
                    onClick={() => setActionsOpen(!actionsOpen)}
                  >
                    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4" aria-hidden="true">
                      <path d="m5 7.5 5 5 5-5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                  {actionsOpen && (
                    <div id="active-view-actions" role="group" aria-label="View actions" className="absolute left-0 top-full z-30 mt-1 min-w-36 rounded-md border border-gray-200 bg-white p-1 text-sm shadow-lg">
                      <button
                        type="button"
                        className="block w-full whitespace-nowrap rounded px-3 py-1.5 text-left text-gray-700 hover:bg-gray-100 focus-visible:outline-2 focus-visible:outline-blue-600"
                        onClick={() => {
                          setActionsOpen(false);
                          setDeleteTarget(null);
                          setViewError(null);
                          setNewViewName(v.name);
                          setIsRenaming(true);
                        }}
                      >
                        Rename view
                      </button>
                      <button
                        type="button"
                        className="block w-full whitespace-nowrap rounded px-3 py-1.5 text-left text-red-700 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-red-600"
                        onClick={() => {
                          setActionsOpen(false);
                          closeEditor();
                          setDeleteTarget({ id: viewId, name: v.name });
                        }}
                      >
                        Delete view
                      </button>
                    </div>
                  )}
                </div>
              )}
            </span>
          );
        })}
        {!hasViewChanges && (
          <button
            type="button"
            onClick={() => void handleCreateView()}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-4 w-4 shrink-0" aria-hidden="true">
              <path d="M10 4v12M4 10h12" strokeLinecap="round" />
            </svg>
            Add New View
          </button>
        )}
        {!hasViewChanges && viewError && !isRenaming && !deleteTarget && (
          <p role="alert" className="basis-full text-sm text-red-700">{viewError}</p>
        )}
      </div>
      {hasViewChanges && (
        <section aria-label="Unsaved view changes" className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm">
          <p className="mr-auto text-gray-700 wrap-anywhere">
            <strong>{activeViewName}</strong> · Unsaved changes
          </p>
          <button type="button" disabled={busy} onClick={restoreSavedView} className="rounded px-3 py-1.5 text-gray-700 hover:bg-gray-100 focus-visible:outline-2 focus-visible:outline-blue-600">
            Discard changes
          </button>
          <button type="button" disabled={busy} onClick={() => void handleCreateView()} className="rounded bg-gray-100 px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-200 focus-visible:outline-2 focus-visible:outline-blue-600">
            Save as new view
          </button>
          <button type="button" disabled={busy} onClick={() => void handleUpdateView()} className="rounded bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50">
            Save view
          </button>
          {viewError && !isRenaming && !deleteTarget && <p role="alert" className="basis-full text-red-700">{viewError}</p>}
        </section>
      )}
      <div className="xl:flex xl:items-start xl:gap-6">
        {!hidden && (
          <ViewsFiltersCollapsible
            {...filterPanelProps}
            className={`xl:w-72 xl:shrink-0 xl:sticky xl:top-4 xl:max-h-[calc(100vh-2rem)] xl:overflow-y-auto ${styles.filtersScrollbar}`}
          />
        )}
        <div className="min-w-0 xl:flex-1">{children}</div>
      </div>
    </div>
  );
}
