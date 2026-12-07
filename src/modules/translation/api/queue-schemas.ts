import { z } from 'zod';

const limit = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().max(100));
const offset = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().int().max(2_000_000_000));
export const queuePageSchema = z.object({ limit: limit.optional(), offset: offset.optional() });

const target = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['episode', 'batch', 'session']), id: z.uuid() }),
  z.strictObject({ kind: z.literal('session-episode'), id: z.uuid(), episodeId: z.uuid() }),
]);
export const cancelQueueSchema = z.union([
  z.strictObject({ all: z.literal(true) }),
  z.strictObject({ items: z.array(target).min(1).max(100) }),
]);
