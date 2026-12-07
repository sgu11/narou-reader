import { and, eq, inArray } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { jobRuns, novels } from '@/lib/db/schema';
import { env, resolveInstanceModel } from '@/lib/env';
import { getJobQueue } from '@/modules/jobs/application/job-queue';
import type { IngestAllJobPayload } from '@/modules/jobs/application/job-handlers';
import { withNovelWork } from '@/modules/jobs/application/novel-work-transaction';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import { SYSTEM_OWNER_USER_ID } from '../domain/constants';
import {
  isModelForTranslationProvider,
  lockedEpisodeTranslationModel,
} from '../domain/provider-routing';
import { isEpisodeWorkerModel } from '../domain/episode-pipeline';
import type { EpisodeWorkSelection } from '../api/episode-work-schema';
import { EpisodeWorkChanged, selectEpisodeWork } from './episode-work-selection';
import { queueNovelResidueRepairs } from './queue-novel-residue-repairs';
import { getServerModelSettings } from './server-model-settings';
import { createTranslationSession, resolveSessionWorkerModel } from './translation-sessions';

export class EpisodeCollectionActive extends Error {}

export async function previewEpisodeWork(novelId: string, selection: EpisodeWorkSelection) {
  const db = getDb();
  const [novel] = await db
    .select({ sourceSite: novels.sourceSite })
    .from(novels)
    .where(eq(novels.id, novelId));
  if (!novel) return null;
  if (selection.action === 'collect' || selection.action === 'repair') {
    return (await selectEpisodeWork(db, novelId, selection)).preview;
  }
  const settings = await getServerModelSettings();
  const lockedModel = lockedEpisodeTranslationModel(novel.sourceSite);
  const model = await resolveSessionWorkerModel(settings, lockedModel, selection.modelName);
  const defaultWorker = resolveInstanceModel(
    settings.workloadOverrides?.translate,
    settings.modelName
  );
  const provider = env.TRANSLATION_PROVIDER;
  const availableModels = lockedModel
    ? [lockedModel]
    : [...new Set([defaultWorker, ...settings.favoriteModels])].filter(
        (name) =>
          isModelForTranslationProvider(name, provider) && isEpisodeWorkerModel(name, provider)
      );
  const { preview } = await selectEpisodeWork(db, novelId, { ...selection, modelName: model });
  return { ...preview, model, availableModels, modelLocked: Boolean(lockedModel) };
}

export async function startEpisodeWork(
  novelId: string,
  selection: EpisodeWorkSelection,
  expected: string
) {
  if (selection.action === 'collect') {
    return withNovelWork(novelId, async (admission) => {
      const { db } = admission;
      const { targets, preview } = await selectEpisodeWork(db, novelId, selection);
      if (preview.signature !== expected) throw new EpisodeWorkChanged();
      if (!targets.length) return { queued: 0 };
      const [active] = await db
        .select({ id: jobRuns.id })
        .from(jobRuns)
        .where(
          and(
            eq(jobRuns.entityType, 'novel'),
            eq(jobRuns.entityId, novelId),
            eq(jobRuns.jobType, 'catalog.ingest-all'),
            inArray(jobRuns.status, ['queued', 'running'])
          )
        )
        .limit(1);
      if (active) throw new EpisodeCollectionActive();
      const payload: IngestAllJobPayload = {
        novelId,
        episodeIds: targets.map(({ id }) => id),
        limit: targets.length,
        discovered: 0,
        ownerUserId: SYSTEM_OWNER_USER_ID,
      };
      await getJobQueue().enqueue('catalog.ingest-all', payload, {
        entityId: novelId,
        entityType: 'novel',
        admission,
      });
      return { queued: targets.length };
    });
  }
  if (selection.action === 'repair') {
    const { targets, preview } = await selectEpisodeWork(getDb(), novelId, selection);
    if (preview.signature !== expected) throw new EpisodeWorkChanged();
    const editions = new Map(
      targets.flatMap(({ id, edition }) => (edition ? [[id, edition] as const] : []))
    );
    if (!editions.size) return { queued: 0 };
    const result = await queueNovelResidueRepairs(novelId, await resolveUserId(), true, editions);
    return { queued: result?.queued ?? 0 };
  }
  const result = await createTranslationSession(novelId, { episodeWork: selection, expected });
  return { queued: result.total };
}
