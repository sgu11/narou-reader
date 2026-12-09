import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { novelGlossaryEntries } from '@/lib/db/schema';
import type { V2GlossaryItem } from '../api/schemas';

export async function getNovelGlossary(
  novelId: string,
  includeRejected = false
): Promise<V2GlossaryItem[]> {
  const entries = novelGlossaryEntries;
  return getDb()
    .select({
      id: entries.id,
      termJa: entries.termJa,
      reading: entries.reading,
      termKo: entries.termKo,
      category: entries.category,
      status: entries.status,
      notes: entries.notes,
      importance: entries.importance,
    })
    .from(entries)
    .where(
      and(
        eq(entries.novelId, novelId),
        includeRejected ? undefined : inArray(entries.status, ['confirmed', 'suggested'])
      )
    )
    .orderBy(desc(entries.importance), asc(entries.id));
}
