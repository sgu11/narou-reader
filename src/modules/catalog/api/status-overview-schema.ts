import { z } from 'zod';

export const translationModelCountSchema = z.object({
  modelName: z.string(),
  translatedEpisodes: z.number().int(),
});

export const novelStatusOverviewSchema = z.object({
  fetchedEpisodes: z.number().int(),
  translatedEpisodes: z.number().int(),
  activeTranslations: z.number().int(),
  orphanedEpisodes: z.number().int().default(0),
  translatedByModel: z.array(translationModelCountSchema),
});

export type TranslationModelCount = z.infer<typeof translationModelCountSchema>;
export type NovelStatusOverview = z.infer<typeof novelStatusOverviewSchema>;
