export type LibraryFilter = 'all' | 'reading' | 'new' | 'completed' | 'pending';
export type LibrarySort = 'recent' | 'title' | 'unread';

export interface ShelfQuery {
  filter: LibraryFilter;
  sort: LibrarySort;
  query: string;
}

export function shelfHref({ filter, sort, query }: ShelfQuery, page = 1): string {
  const params = new URLSearchParams();
  if (filter !== 'all') params.set('filter', filter);
  if (query.trim()) params.set('q', query.trim());
  if (sort !== 'recent') params.set('sort', sort);
  if (page > 1) params.set('page', String(page));
  return params.size ? `/library?${params}` : '/library';
}
