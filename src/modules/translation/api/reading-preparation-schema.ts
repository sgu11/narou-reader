import { z } from 'zod';

export const episodeCursorSchema = z.number().int().min(0).max(2_147_483_647);

export const readingPreparationInputSchema = z
  .object({
    after: episodeCursorSchema,
    scope: z.union([z.literal(1), z.literal(10), z.literal(50), z.literal('all')]),
    through: episodeCursorSchema.optional(),
    intent: z.enum(['preview', 'start']),
  })
  .refine(({ after, through }) => through === undefined || through >= after)
  .refine(
    ({ scope, through, intent }) => scope !== 'all' || intent === 'preview' || through !== undefined
  );
