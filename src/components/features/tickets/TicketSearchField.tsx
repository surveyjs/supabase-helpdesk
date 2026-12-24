import styles from './TicketSearchField.module.css';

export function TicketSearchField({ label, search, clearHref, placeholder = label + '…' }: {
  label: string;
  search: string;
  clearHref: string;
  placeholder?: string;
}) {
  const clearClassName = styles.clear + ' flex items-center rounded-r-md px-2.5 focus-visible:outline-2 focus-visible:outline-blue-600';
  const clearIcon = (
    <svg aria-hidden="true" focusable="false" width={15} height={15} viewBox="0 0 16 16" style={{ flex: 'none' }}>
      <circle cx="8" cy="8" r="8" className="fill-gray-500" />
      <path d="M5.5 5.5l5 5m0-5l-5 5" fill="none" className="stroke-white" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  );

  return (
    <div className="min-w-0 flex-1" style={{ position: 'relative' }}>
      <input
        type="text"
        inputMode="search"
        role="searchbox"
        name="q"
        defaultValue={search}
        placeholder={placeholder}
        className="form-input w-full h-[36px]"
        style={{ paddingRight: '2rem' }}
        aria-label={label}
      />
      {search ? (
        <a href={clearHref} aria-label="Clear search" className={clearClassName}>
          {clearIcon}
        </a>
      ) : (
        <button type="reset" aria-label="Clear search" className={clearClassName}>
          {clearIcon}
        </button>
      )}
    </div>
  );
}
