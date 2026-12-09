import { FilterDropdown } from './FilterDropdown';

export function CategorySelect({ categories, current, basePath, searchParams }: {
  categories: { id: string; name: string }[];
  current: string;
  basePath: string;
  searchParams: Record<string, string>;
}) {
  return (
    <FilterDropdown
      label="Product"
      name="category"
      current={current}
      options={categories.map(({ id, name }) => ({ value: id, label: name }))}
      basePath={basePath}
      searchParams={searchParams}
    />
  );
}
