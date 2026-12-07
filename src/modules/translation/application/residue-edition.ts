import { createHash } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { getDb, type DatabaseTransaction } from '@/lib/db/client';
import { episodes, translations } from '@/lib/db/schema';
import {
  inspectResidue,
  residueSpans,
  type ResidueFinding,
  type ResidueSection,
} from '../domain/script-residue';
import { hasMatchingLineStructure, normalizeNewlines } from '../domain/line-structure';

export interface ResidueFindingWithContext extends ResidueFinding {
  lineText: string;
  sourceText: string | null;
  spans: Array<[number, number]>;
}

export interface ResidueReference {
  translationId: string;
  digest: string;
  canonical: boolean;
  requireSelected?: true;
}

export class ResidueConflict extends Error {}

export async function getResidueEdition(
  episodeId: string,
  editionId?: string,
  tx?: DatabaseTransaction
) {
  const db = tx ?? getDb();
  const query = db
    .select({
      translationId: translations.id,
      canonical: translations.isCanonical,
      editionChecksum: translations.sourceChecksum,
      sourceChecksum: episodes.rawHtmlChecksum,
      source: {
        body: episodes.normalizedTextJa,
        preface: episodes.prefaceJa,
        afterword: episodes.afterwordJa,
      },
      draft: {
        body: translations.translatedText,
        preface: translations.translatedPreface,
        afterword: translations.translatedAfterword,
      },
    })
    .from(translations)
    .innerJoin(episodes, eq(episodes.id, translations.episodeId))
    .where(
      and(
        eq(episodes.id, episodeId),
        eq(translations.targetLanguage, 'ko'),
        eq(translations.status, 'available'),
        editionId ? eq(translations.id, editionId) : undefined
      )
    )
    .orderBy(desc(translations.isCanonical), desc(translations.createdAt), desc(translations.id))
    .limit(1);
  const [edition] = tx ? await query.for('share') : await query;
  if (!edition) return null;
  const { canonical, ...content } = edition;
  const digest = createHash('sha256').update(JSON.stringify(content)).digest('hex');
  const current =
    !!edition.sourceChecksum &&
    edition.sourceChecksum !== 'unknown' &&
    edition.sourceChecksum === edition.editionChecksum;
  const report = inspectResidue(edition.source, edition.draft);
  const sectionCache = new Map<
    ResidueSection,
    { draftLines: string[]; sourceLines: string[]; sourceRaw: string; aligned: boolean }
  >();
  for (const section of new Set(report.findings.map((f) => f.section))) {
    const draftSection = edition.draft[section] ?? '';
    const sourceSection = edition.source[section] ?? '';
    sectionCache.set(section, {
      draftLines: normalizeNewlines(draftSection).split('\n'),
      sourceLines: normalizeNewlines(sourceSection).split('\n'),
      sourceRaw: sourceSection,
      aligned: hasMatchingLineStructure(sourceSection, draftSection),
    });
  }
  const findingsWithContext: ResidueFindingWithContext[] = report.findings.map((finding) => {
    const cached = sectionCache.get(finding.section)!;
    const lineText = cached.draftLines[finding.line - 1] ?? '';
    const sourceLine = cached.aligned ? (cached.sourceLines[finding.line - 1] ?? null) : null;
    const reference = cached.aligned ? (sourceLine ?? '') : cached.sourceRaw;
    return {
      ...finding,
      lineText,
      sourceText: sourceLine,
      spans: residueSpans(lineText, reference, cached.aligned),
    };
  });
  const reason =
    report.findings.length === 0 ? 'no_findings' : current ? report.reason : 'source_changed';
  return {
    ...edition,
    reference: { translationId: edition.translationId, digest, canonical },
    report: {
      ...report,
      findings: findingsWithContext,
      repairable: current && report.repairable,
      reason,
    },
  };
}

export async function requireResidueEdition(
  episodeId: string,
  reference: ResidueReference,
  tx?: DatabaseTransaction
) {
  const edition = await getResidueEdition(
    episodeId,
    reference.requireSelected ? undefined : reference.translationId,
    tx
  );
  if (
    !edition?.report.repairable ||
    reference.translationId !== edition.translationId ||
    reference.digest !== edition.reference.digest ||
    reference.canonical !== edition.canonical
  )
    throw new ResidueConflict('Source or saved translation changed.');
  return edition;
}
