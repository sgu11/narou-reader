import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import type { V2LibraryIndexItem, V2LibraryIndexResponse } from '../api/schemas';
import { getNovelSummaries } from './novel-summaries';

export async function getLibraryIndex(): Promise<Omit<V2LibraryIndexResponse, 'generatedAt'>> {
  const rows = await getNovelSummaries(await resolveUserId());
  const items: V2LibraryIndexItem[] = [];
  let continueReading: V2LibraryIndexItem | null = null;
  const filterCounts = { all: rows.length, reading: 0, new: 0, pending: 0, completed: 0 };

  for (const { item, canContinue } of rows) {
    items.push(item);
    if (item.currentEpisodeId) filterCounts.reading++;
    if (item.hasNewEpisodes) filterCounts.new++;
    if (item.activeTranslationCount > 0) filterCounts.pending++;
    if (item.isCompleted) filterCounts.completed++;
    if (
      canContinue &&
      item.lastReadAt &&
      (!continueReading?.lastReadAt || item.lastReadAt > continueReading.lastReadAt)
    ) {
      continueReading = item;
    }
  }

  return { items, continueReading, filterCounts };
}
