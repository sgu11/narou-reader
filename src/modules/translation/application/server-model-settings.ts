import { eq } from 'drizzle-orm';
import { getDefaultUserId } from '@/lib/auth/default-user';
import { getDb } from '@/lib/db/client';
import { translationSettings } from '@/lib/db/schema';
import { env, resolveInstanceModel } from '@/lib/env';
import { DEEPSEEK_EPISODE_WORKER, isEpisodeWorkerModel } from '../domain/episode-pipeline';
import { isModelForTranslationProvider, OPENCODE_GO_MUSE_MODEL } from '../domain/provider-routing';
import { resolveEffectiveGlobalPrompt } from '../domain/default-prompt';

export async function getServerModelSettings() {
  const [settings] = await getDb()
    .select({
      modelName: translationSettings.modelName,
      workloadOverrides: translationSettings.workloadOverrides,
      favoriteModels: translationSettings.favoriteModels,
      globalPrompt: translationSettings.globalPrompt,
    })
    .from(translationSettings)
    .where(eq(translationSettings.userId, getDefaultUserId()))
    .limit(1);
  const provider = env.TRANSLATION_PROVIDER;
  const storedOverrides = settings?.workloadOverrides ?? {};
  const storedModel = resolveInstanceModel(settings?.modelName);
  const workloadOverrides = Object.fromEntries(
    Object.entries(storedOverrides).filter(
      ([, model]) =>
        typeof model === 'string' &&
        model.trim() &&
        isModelForTranslationProvider(model.trim(), provider)
    )
  );
  if (provider === 'opencode-go') {
    for (const key of ['compare', 'bootstrap'] as const) {
      if (storedOverrides[key] && !workloadOverrides[key]) {
        workloadOverrides[key] = OPENCODE_GO_MUSE_MODEL;
      }
    }
  }
  if (!isEpisodeWorkerModel(workloadOverrides.translate ?? storedModel, provider)) {
    workloadOverrides.translate = isEpisodeWorkerModel(storedModel, provider)
      ? storedModel
      : DEEPSEEK_EPISODE_WORKER;
  }
  return {
    provider,
    globalPrompt: resolveEffectiveGlobalPrompt(settings?.globalPrompt),
    modelName: storedModel,
    workloadOverrides,
    favoriteModels: (settings?.favoriteModels ?? []).filter((model) =>
      isModelForTranslationProvider(model, provider)
    ),
  };
}
