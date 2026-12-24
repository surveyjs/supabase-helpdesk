'use client';

import { useActionState } from 'react';
import { toggleKbVisibility } from '@/lib/actions/kb';

export function KbVisibilitySwitch({ visible, canEdit }: { visible: boolean; canEdit: boolean }) {
  const [state, formAction, pending] = useActionState(toggleKbVisibility, {});

  return (
    <form action={canEdit ? formAction : undefined}>
      {canEdit && <input type="hidden" name="visible" value={String(!visible)} />}
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <label htmlFor="kb-visibility-switch" className="block text-sm text-gray-900">
            Public visibility
          </label>
          <p id="kb-visibility-description" className="mt-1 text-xs text-gray-600">
            When enabled, published articles are&nbsp;visible to&nbsp;the&nbsp;public.
            {!canEdit && ' Only admins can change visibility.'}
          </p>
        </div>
        <button
          id="kb-visibility-switch"
          type="submit"
          role="switch"
          aria-checked={visible}
          aria-describedby="kb-visibility-description"
          disabled={!canEdit || pending}
          className="flex h-7 w-12 shrink-0 items-center rounded-full bg-gray-500 p-1 transition-colors aria-checked:bg-blue-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-70 motion-reduce:transition-none"
        >
          <span
            aria-hidden="true"
            className={`size-5 rounded-full bg-white transition-transform motion-reduce:transition-none ${visible ? 'translate-x-5' : 'translate-x-0'}`}
          />
        </button>
      </div>
      {state.error && <p role="alert" className="mt-2 text-sm text-red-700">{state.error}</p>}
    </form>
  );
}
