import { FilterDropdown } from './FilterDropdown';

const STATUS_OPTIONS = [
  { value: 'active', label: 'Open' },
  { value: 'closed', label: 'Closed' },
];

export function StatusFilter({ current, basePath, searchParams }: {
  current: string;
  basePath: string;
  searchParams: Record<string, string>;
}) {
  return (
    <FilterDropdown
      label="Status"
      name="status"
      current={current}
      options={STATUS_OPTIONS}
      basePath={basePath}
      searchParams={searchParams}
    />
  );
}
