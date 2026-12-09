import { resolveAdultContext } from '@/modules/catalog/application/adult-context';
import { listProfiles } from '@/modules/identity/application/profiles';
import { resolveUserContext } from '@/modules/identity/application/resolve-user-context';
import { getServerModelSettings } from '@/modules/translation/application/server-model-settings';
import { getTranslationQueue } from '@/modules/translation/application/translation-queue';
import type { V2BootstrapResponse } from '../api/schemas';
import { getLibraryCounts } from './novel-summaries';

export async function getBootstrap(): Promise<V2BootstrapResponse> {
  const [context, { profiles }, translation, library, queue] = await Promise.all([
    resolveUserContext(),
    listProfiles(),
    getServerModelSettings(),
    getLibraryCounts(),
    getTranslationQueue(0, 0),
  ]);
  const adult = await resolveAdultContext(context.userId);
  const summaries = profiles.map((profile) => ({
    id: profile.id,
    name: profile.displayName,
    isActive: context.authStrategy === 'profile' && context.userId === profile.id,
  }));

  return {
    activeProfile: summaries.find((profile) => profile.isActive) ?? null,
    profiles: summaries,
    locale: context.preferredUiLocale,
    adultContentEnabled: adult?.adultContentEnabled ?? true,
    translation: {
      provider: translation.provider,
      modelName: translation.modelName,
      favoriteModels: translation.favoriteModels,
    },
    counts: {
      ...library,
      queueRunning: queue.running,
      queueQueued: queue.queued,
      queueStalled: queue.stalled,
    },
    serverTime: new Date().toISOString(),
  };
}
