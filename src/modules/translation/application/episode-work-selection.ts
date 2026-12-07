import { createHash } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Database, DatabaseTransaction } from '@/lib/db/client';
import { episodes } from '@/lib/db/schema';
import {
  getEpisodeListTranslations,
  getParagraphShortfall,
} from '@/modules/catalog/infra/episode-list-translations';
import { activeTranslationWork } from './active-translation-sql';
import { getPlannedEpisodeIds } from './planned-episodes';
import { parseResidueCursor, RESIDUE_WARNING_CODE, scanNovelResidue } from './scan-novel-residue';
import { hasMatchingWarning } from './quality-warning-sql';
import type { EpisodeWorkPreview, EpisodeWorkSelection } from '../api/episode-work-schema';

export class EpisodeWorkChanged extends Error {}

export async function selectEpisodeWork(
  db: Database | DatabaseTransaction,
  novelId: string,
  selection: EpisodeWorkSelection
) {
  const { available, paragraphCounts, hasActionableWarning } = getEpisodeListTranslations(db);
  const [rows, planned] = await Promise.all([
    db
      .select({
        id: episodes.id,
        number: episodes.episodeNumber,
        fetchStatus: episodes.fetchStatus,
        edition: available.id,
        residue: sql<boolean>`coalesce(${hasMatchingWarning(available.qualityWarnings, { code: RESIDUE_WARNING_CODE, actionable: true })}, false)`,
        hasActionableWarning,
        pending: sql<boolean>`exists (select 1 from translations t where t.episode_id="episodes"."id"
        and t.target_language='ko' and ${activeTranslationWork})`,
        ...paragraphCounts,
      })
      .from(episodes)
      .leftJoinLateral(available, sql`true`)
      .where(
        and(
          eq(episodes.novelId, novelId),
          isNull(episodes.orphanedAt),
          selection.after === undefined ? undefined : gt(episodes.episodeNumber, selection.after),
          selection.episodeIds === undefined
            ? undefined
            : sql`"episodes"."id" in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(selection.episodeIds)}::jsonb))`
        )
      )
      .orderBy(episodes.episodeNumber, episodes.id),
    getPlannedEpisodeIds(db, novelId),
  ]);
  const scope = rows.filter((row) => {
    const fetched = row.fetchStatus === 'fetched';
    const shortfall = getParagraphShortfall(row) != null;
    switch (selection.filter) {
      case 'uncollected':
        return !fetched;
      case 'untranslated':
        return fetched && !row.edition;
      case 'quality':
        return shortfall || row.hasActionableWarning;
      case 'paragraph-shortfall':
        return shortfall;
      case 'residue':
        return row.residue;
      case 'translated':
        return Boolean(row.edition);
      case 'fetched':
        return fetched;
      case 'pending':
        return !fetched || row.pending || planned.has(row.id);
      default:
        return true;
    }
  });
  const applies = scope.filter((row) => {
    switch (selection.action) {
      case 'collect':
        return row.fetchStatus !== 'fetched';
      case 'prepare':
        return row.fetchStatus !== 'fetched' || !row.edition;
      case 'translate':
        return row.fetchStatus === 'fetched' && !row.edition;
      case 'retranslate':
        return row.fetchStatus === 'fetched' && Boolean(row.edition);
      case 'repair':
        return row.fetchStatus === 'fetched' && row.residue;
    }
  });
  const idle = applies.filter(
    (row) => !row.pending && !planned.has(row.id) && row.fetchStatus !== 'fetching'
  );
  let candidates = idle;
  if (selection.action === 'repair' && idle.length) {
    const repairable = new Set<string>();
    const ids = idle.map(({ id }) => id);
    let cursor: ReturnType<typeof parseResidueCursor> = null;
    do {
      const result = await scanNovelResidue(novelId, cursor, true, ids, db);
      for (const finding of result.findings) {
        if (finding.repairable) repairable.add(finding.episodeId + ':' + finding.translationId);
      }
      cursor = result.next ? parseResidueCursor(result.next) : null;
    } while (cursor);
    candidates = idle.filter(({ id, edition }) => repairable.has(id + ':' + edition));
  }
  const targets = selection.limit === 'all' ? candidates : candidates.slice(0, selection.limit);
  const preview: EpisodeWorkPreview = {
    available: candidates.length,
    total: targets.length,
    excluded: scope.length - candidates.length,
    busy: applies.length - idle.length,
    collect:
      selection.action === 'collect' || selection.action === 'prepare'
        ? targets.filter((row) => row.fetchStatus !== 'fetched').length
        : 0,
    translate:
      selection.action === 'prepare'
        ? targets.filter((row) => !row.edition).length
        : selection.action === 'translate'
          ? targets.length
          : 0,
    numbers: targets.slice(0, 8).map(({ number }) => number),
    signature: createHash('sha256')
      .update(
        JSON.stringify([
          selection.action,
          selection.modelName ?? null,
          selection.reasoning ?? 'default',
          targets.map(({ id, edition, fetchStatus }) => [id, edition, fetchStatus]),
        ])
      )
      .digest('hex'),
  };
  return { targets, preview };
}
