import { createHash } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { titleTranslationCache } from '@/lib/db/schema';

export function synopsisCacheKey(source: string): string {
  return `synopsis:${createHash('sha256').update(source.trim()).digest('hex')}`;
}

export async function lookupCachedSynopses(sources: string[]): Promise<Map<string, string>> {
  const keys = new Map(
    sources.filter((source) => source.trim()).map((source) => [source, synopsisCacheKey(source)])
  );
  if (!keys.size) return new Map();

  // The earlier metadata prompt translated only the first 1,000 characters.
  const legacyKeys = [...keys.keys()].filter((source) => source.length <= 1000);
  const rows = await getDb()
    .select()
    .from(titleTranslationCache)
    .where(inArray(titleTranslationCache.titleJa, [...new Set([...keys.values(), ...legacyKeys])]));
  const values = new Map(rows.map((row) => [row.titleJa, row.titleKo.trim()]));
  const result = new Map<string, string>();
  for (const [source, key] of keys) {
    const translated = values.get(key) ?? values.get(source);
    if (translated && translated !== source.trim()) result.set(source, translated);
  }
  return result;
}
