import { z } from 'zod';
import {
  isModelForTranslationProvider,
  OPENCODE_GO_MODEL_PREFIX,
} from '@/modules/translation/domain/provider-routing';

const MODEL_LIST_URL = 'https://opencode.ai/inference/go/v1/models';
const CACHE_TTL_MS = 5 * 60_000;

export const OPENCODE_GO_USER_AGENT = 'Shosetu-Reader/1.0';

const modelListSchema = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().optional(),
      type: z.string().optional(),
      limit: z
        .object({
          context: z.number().int().positive().optional(),
          output: z.number().int().nonnegative().optional(),
        })
        .optional(),
      modalities: z
        .object({
          input: z.array(z.string()).optional(),
          output: z.array(z.string()).optional(),
        })
        .optional(),
    })
  ),
});

async function fetchModels(apiKey: string) {
  const response = await fetch(MODEL_LIST_URL, {
    headers: { Authorization: `Bearer ${apiKey}`, 'User-Agent': OPENCODE_GO_USER_AGENT },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`OpenCode Go model catalog HTTP ${response.status}`);

  return modelListSchema
    .parse(await response.json())
    .data.filter(
      (model) =>
        isModelForTranslationProvider(`${OPENCODE_GO_MODEL_PREFIX}${model.id}`, 'opencode-go') &&
        (!model.type || model.type === 'chat') &&
        (model.modalities?.input?.includes('text') ?? true) &&
        (model.modalities?.output?.includes('text') ?? true)
    )
    .map((model) => ({
      id: `${OPENCODE_GO_MODEL_PREFIX}${model.id}`,
      name: model.name ?? model.id,
      contextLength: model.limit?.context ?? null,
      maxOutputTokens: model.limit?.output || undefined,
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

let cache:
  | {
      apiKey: string;
      expiresAt: number;
      models: ReturnType<typeof fetchModels>;
    }
  | undefined;

export function getOpenCodeGoModels(apiKey: string) {
  if (cache?.apiKey === apiKey && cache.expiresAt > Date.now()) return cache.models;

  const models = fetchModels(apiKey).catch((error: unknown) => {
    if (cache?.models === models) cache = undefined;
    throw error;
  });
  cache = { apiKey, expiresAt: Date.now() + CACHE_TTL_MS, models };
  return models;
}
