import { parseInput } from '@/modules/source/infra/registry';
import { v2SourceTypeSchema, type V2SourceType } from '../api/schemas';

export function resolveSourceType(
  sourceSite: string | null,
  sourceId: string,
  sourceUrl?: string
): V2SourceType {
  const source = v2SourceTypeSchema.safeParse(sourceSite);
  if (source.success && source.data !== 'unknown') return source.data;
  return (sourceUrl && parseInput(sourceUrl)?.site) || parseInput(sourceId)?.site || 'unknown';
}
