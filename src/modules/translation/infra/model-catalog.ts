import { env, type ReasoningEffort } from '@/lib/env';
import { logger } from '@/lib/logger';
import { getOpenRouterModels, type OpenRouterModel } from '@/lib/openrouter/models-cache';
import { getCpaModels } from '@/lib/cpa/models-cache';
import { getOpenCodeGoModels } from '@/lib/opencode-go/models-cache';
import { openCodeGoModelId, type TranslationProviderPreference } from '../domain/provider-routing';

export interface TranslationModelOption {
  id: string;
  name: string;
  contextLength: number | null;
  promptPrice: string | null;
  completionPrice: string | null;
}

export class OpenRouterReasoningCapabilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpenRouterReasoningCapabilityError';
  }
}

export interface OpenRouterReasoningProfileInput {
  modelName: string;
  reasoning: ReasoningEffort;
  workload?: string;
}

export interface OpenRouterReasoningValidationResult {
  status: 'validated' | 'unknown-model' | 'catalog-unavailable';
  model?: OpenRouterModel;
}

function requestedOpenRouterEffort(reasoning: ReasoningEffort): string {
  return reasoning === 'off' ? 'none' : reasoning;
}

function workloadPrefix(input: OpenRouterReasoningProfileInput): string {
  return input.workload ? `${input.workload} workload` : 'configured workload';
}

export function assertOpenRouterReasoningProfileCompatible(
  input: OpenRouterReasoningProfileInput,
  model: Pick<OpenRouterModel, 'id' | 'reasoning'> | null | undefined
): void {
  const capabilities = model?.reasoning;
  if (!capabilities) return;

  if (input.reasoning === 'off' && capabilities.mandatory === true) {
    throw new OpenRouterReasoningCapabilityError(
      `OpenRouter model "${input.modelName}" requires reasoning, but the ${workloadPrefix(input)} is configured with reasoning "off". Choose a model that supports effort "none" or configure low, high, or xhigh reasoning.`
    );
  }

  const requestedEffort = requestedOpenRouterEffort(input.reasoning);
  if (
    capabilities.supportedEfforts !== null &&
    !capabilities.supportedEfforts.includes(requestedEffort)
  ) {
    const supported =
      capabilities.supportedEfforts.length > 0
        ? capabilities.supportedEfforts.join(', ')
        : 'none reported';
    throw new OpenRouterReasoningCapabilityError(
      `OpenRouter model "${input.modelName}" does not support reasoning effort "${requestedEffort}" required by the ${workloadPrefix(input)} (supported: ${supported}).`
    );
  }
}

export async function validateOpenRouterReasoningProfile(
  input: OpenRouterReasoningProfileInput
): Promise<OpenRouterReasoningValidationResult> {
  let models: OpenRouterModel[];
  try {
    models = await getOpenRouterModels();
  } catch (error) {
    logger.warn('OpenRouter reasoning capability validation unavailable', {
      modelName: input.modelName,
      workload: input.workload,
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return { status: 'catalog-unavailable' };
  }

  const model = models.find((entry) => entry.id === input.modelName);
  if (!model) return { status: 'unknown-model' };

  assertOpenRouterReasoningProfileCompatible(input, model);
  return { status: 'validated', model };
}

export const NATIVE_DEEPSEEK_MODELS: TranslationModelOption[] = [
  {
    id: 'deepseek/deepseek-v4-flash',
    name: 'DeepSeek V4 Flash (native)',
    contextLength: 1_000_000,
    promptPrice: null,
    completionPrice: null,
  },
  {
    id: 'deepseek/deepseek-v4-pro',
    name: 'DeepSeek V4 Pro (native)',
    contextLength: 1_000_000,
    promptPrice: null,
    completionPrice: null,
  },
];

const NATIVE_DEEPSEEK_MODEL_IDS = new Set(NATIVE_DEEPSEEK_MODELS.map((model) => model.id));

export function isNativeDeepSeekModelName(modelName: string): boolean {
  return NATIVE_DEEPSEEK_MODEL_IDS.has(modelName);
}

export function mergeTranslationModelCatalog(
  openRouterModels: OpenRouterModel[]
): TranslationModelOption[] {
  const byId = new Map<string, TranslationModelOption>();
  for (const model of NATIVE_DEEPSEEK_MODELS) {
    byId.set(model.id, model);
  }
  for (const model of openRouterModels) {
    if (byId.has(model.id)) continue;
    byId.set(model.id, {
      id: model.id,
      name: model.name,
      contextLength: model.contextLength,
      promptPrice: model.promptPrice,
      completionPrice: model.completionPrice,
    });
  }
  return [...byId.values()];
}

export async function getTranslationModelCatalog(
  preference: TranslationProviderPreference = 'auto'
): Promise<TranslationModelOption[]> {
  if (preference === 'deepseek-native') {
    return env.DEEPSEEK_API_KEY ? NATIVE_DEEPSEEK_MODELS : [];
  }

  if (preference === 'opencode-go') {
    return env.OPENCODE_API_KEY
      ? (await getOpenCodeGoModels(env.OPENCODE_API_KEY)).map(({ id, name, contextLength }) => ({
          id,
          name,
          contextLength,
          promptPrice: null,
          completionPrice: null,
        }))
      : [];
  }

  const includeNative = preference === 'auto' && Boolean(env.DEEPSEEK_API_KEY);
  const byId = new Map<string, TranslationModelOption>();
  if (includeNative) {
    for (const model of NATIVE_DEEPSEEK_MODELS) byId.set(model.id, model);
  }

  if ((preference === 'auto' || preference === 'openrouter') && env.OPENROUTER_API_KEY) {
    try {
      for (const model of await getOpenRouterModels()) {
        if (byId.has(model.id)) continue;
        byId.set(model.id, {
          id: model.id,
          name: model.name,
          contextLength: model.contextLength,
          promptPrice: model.promptPrice,
          completionPrice: model.completionPrice,
        });
      }
    } catch (error) {
      logger.warn('OpenRouter translation model catalog unavailable', {
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  if ((preference === 'auto' || preference === 'cpa') && env.CPA_KEY) {
    try {
      for (const model of await getCpaModels()) {
        if (byId.has(model.id)) continue;
        byId.set(model.id, {
          id: model.id,
          name: model.name,
          contextLength: model.contextLength,
          promptPrice: null,
          completionPrice: null,
        });
      }
    } catch (error) {
      logger.warn('CPA translation model catalog unavailable', {
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  if (preference === 'auto' && env.OPENCODE_API_KEY) {
    try {
      for (const model of await getTranslationModelCatalog('opencode-go')) {
        byId.set(model.id, model);
      }
    } catch (error) {
      logger.warn('OpenCode Go translation model catalog unavailable', {
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  return [...byId.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export async function isSupportedTranslationModel(
  modelName: string,
  preference: TranslationProviderPreference = 'auto'
): Promise<boolean> {
  if (preference === 'opencode-go' || openCodeGoModelId(modelName)) {
    if (!env.OPENCODE_API_KEY || (preference !== 'auto' && preference !== 'opencode-go'))
      return false;
    return (await getOpenCodeGoModels(env.OPENCODE_API_KEY)).some(
      (model) => model.id === modelName
    );
  }
  if (preference === 'deepseek-native') {
    return Boolean(env.DEEPSEEK_API_KEY) && isNativeDeepSeekModelName(modelName);
  }
  if (preference === 'openrouter') {
    if (!env.OPENROUTER_API_KEY) return false;
    return (await getOpenRouterModels()).some((model) => model.id === modelName);
  }
  if (preference === 'cpa') {
    if (!env.CPA_KEY) return false;
    return (await getCpaModels()).some((model) => model.id === modelName);
  }
  if (isNativeDeepSeekModelName(modelName) && env.DEEPSEEK_API_KEY) {
    return true;
  }
  if (!modelName.includes('/') && env.CPA_KEY) {
    if ((await getCpaModels()).some((model) => model.id === modelName)) return true;
  }
  if (!env.OPENROUTER_API_KEY) return false;
  return (await getOpenRouterModels()).some((model) => model.id === modelName);
}
