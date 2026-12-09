import { toQuery } from '@/lib/utils/query-string';

export function FilterDropdown({ label, name, current, options, basePath, searchParams }: {
  label: string;
  name: string;
  current: string;
  options: { value: string; label: string }[];
  basePath: string;
  searchParams: Record<string, string>;
}) {
  const selected = options.find(({ value }) => value === current);
  if (!options.length) return null;

  const filterHref = (value: string) =>
    basePath + toQuery({ ...searchParams, [name]: value, page: '' });

  return (
    <div className={selected
      ? 'inline-flex rounded-md bg-blue-50 text-blue-700 hover:bg-blue-100'
      : 'inline-flex rounded-md bg-gray-100 text-gray-700 hover:bg-gray-200'
    }>
      <details className="relative" name="ticket-filters">
        <summary className={
          'flex min-h-[36px] cursor-pointer list-none items-center gap-2 rounded-md pl-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-blue-600 [&::-webkit-details-marker]:hidden ' +
          (selected ? 'pr-0' : 'pr-3')
        }>
          {selected?.label ?? label}
          {!selected && <span aria-hidden="true" className="size-1.5 rotate-45 border-b border-r" />}
        </summary>
        <ul className="absolute left-0 top-full z-20 mt-1 max-h-72 min-w-36 w-max max-w-[min(20rem,80vw)] overflow-auto rounded-md border border-gray-200 bg-white p-1 text-gray-800 shadow-md">
          {options.map((option) => (
            <li key={option.value}>
              <a
                href={filterHref(option.value)}
                aria-current={option.value === current ? 'true' : undefined}
                className={option.value === current
                  ? 'block rounded bg-blue-50 px-3 py-2 text-sm text-blue-700'
                  : 'block rounded px-3 py-2 text-sm hover:bg-gray-100'
                }
              >
                {option.label}
              </a>
            </li>
          ))}
        </ul>
      </details>
      {selected && (
        <a
          href={filterHref('')}
          aria-label={'Clear ' + label.toLowerCase() + ' filter'}
          className="flex items-center rounded-r-md pl-2 pr-3 text-lg leading-none focus-visible:outline-2 focus-visible:outline-blue-600"
        >
          <span aria-hidden="true">×</span>
        </a>
      )}
    </div>
  );
}
