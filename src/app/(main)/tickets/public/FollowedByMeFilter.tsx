export function FollowedByMeFilter({ checked }: { checked: boolean }) {
  return (
    <button
      type="submit"
      form="public-tickets-followed-filter"
      role="checkbox"
      aria-checked={checked}
      className="flex cursor-pointer items-center gap-2 text-sm text-gray-700"
    >
      <span
        aria-hidden="true"
        style={{ width: '1rem', height: '1rem', flex: 'none' }}
        className={
          'inline-grid place-items-center rounded border text-xs leading-none ' +
          (checked ? 'border-blue-600 bg-blue-600 text-white' : 'border-gray-400 bg-white')
        }
      >
        {checked && '✓'}
      </span>
      Followed by me
    </button>
  );
}
