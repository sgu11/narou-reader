import { z } from 'zod';

export const episodeWorkActionSchema = z.enum([
  'prepare',
  'collect',
  'translate',
  'retranslate',
  'repair',
]);

export const episodeWorkSelectionSchema = z
  .object({
    action: episodeWorkActionSchema,
    limit: z.union([z.number().int().min(1).max(50), z.literal('all')]),
    after: z.number().int().min(0).max(2147483647).optional(),
    episodeIds: z.array(z.string().uuid()).max(20000).optional(),
    modelName: z.string().trim().min(1).max(200).optional(),
    reasoning: z.enum(['default', 'low']).optional(),
    filter: z
      .enum([
        'all',
        'uncollected',
        'untranslated',
        'quality',
        'paragraph-shortfall',
        'residue',
        'translated',
        'fetched',
        'pending',
      ])
      .optional(),
  })
  .refine(
    ({ action, modelName, reasoning }) =>
      (action !== 'collect' && action !== 'repair') ||
      (modelName === undefined && reasoning === undefined),
    { message: 'Model and reasoning are only available for translation work' }
  );

export const episodeWorkRequestSchema = z.object({
  selection: episodeWorkSelectionSchema,
  expected: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

export type EpisodeWorkAction = z.infer<typeof episodeWorkActionSchema>;
export type EpisodeWorkSelection = z.infer<typeof episodeWorkSelectionSchema>;

export interface EpisodeWorkPreview {
  available: number;
  total: number;
  excluded: number;
  busy: number;
  collect: number;
  translate: number;
  numbers: number[];
  signature: string;
  model?: string;
  availableModels?: string[];
  modelLocked?: boolean;
}
