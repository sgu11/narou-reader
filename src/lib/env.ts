import { z } from 'zod';
import {
  isModelForTranslationProvider,
  NOCTURNE_TRANSLATION_MODEL,
  openCodeGoModelId,
  resolveOpenCodeGoReasoning,
  TRANSLATION_RUNTIME_PROVIDER_KINDS,
  type TranslationProviderPreference,
  type TranslationRuntimeProviderKind,
} from '@/modules/translation/domain/provider-routing';

const reasoningEffortSchema = z.enum(['off', 'low', 'high', 'xhigh']).optional();

const serverEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().optional().default(''),
  TRANSLATION_PROVIDER: z.enum(TRANSLATION_RUNTIME_PROVIDER_KINDS).default('cpa'),
  TRANSLATION_DEFAULT_MODEL: z.string().trim().min(1).optional(),

  OPENROUTER_API_KEY: z.string().optional(),
  OPENROUTER_DEFAULT_MODEL: z.string().optional().default('muse-spark-1.3-contributor'),

  DEEPSEEK_API_KEY: z.string().optional(),
  DEEPSEEK_API_URL: z.string().optional().default('https://api.deepseek.com'),

  CPA_KEY: z.string().optional(),
  CPA_API_URL: z.string().trim().default(''),
  OPENCODE_API_KEY: z.string().trim().optional(),

  OPENROUTER_TRANSLATE_MODEL: z.string().optional(),
  OPENROUTER_SUMMARY_MODEL: z.string().optional(),
  OPENROUTER_EXTRACTION_MODEL: z.string().optional(),
  OPENROUTER_TITLE_MODEL: z.string().optional(),
  OPENROUTER_COMPARE_MODEL: z.string().optional(),
  OPENROUTER_BOOTSTRAP_MODEL: z.string().optional(),
  OPENROUTER_REPAIR_ESCALATION_MODEL: z.string().optional(),

  OPENROUTER_REASONING_TRANSLATE: reasoningEffortSchema,
  OPENROUTER_REASONING_SUMMARY: reasoningEffortSchema,
  OPENROUTER_REASONING_EXTRACTION: reasoningEffortSchema,
  OPENROUTER_REASONING_TITLE: reasoningEffortSchema,
  OPENROUTER_REASONING_COMPARE: reasoningEffortSchema,
  OPENROUTER_REASONING_BOOTSTRAP: reasoningEffortSchema,

  OPENROUTER_MAX_TOKENS_TRANSLATE: z.coerce.number().int().positive().optional(),
  OPENROUTER_MAX_TOKENS_SUMMARY: z.coerce.number().int().positive().optional(),
  OPENROUTER_MAX_TOKENS_EXTRACTION: z.coerce.number().int().positive().optional(),
  OPENROUTER_MAX_TOKENS_TITLE: z.coerce.number().int().positive().optional(),
  OPENROUTER_MAX_TOKENS_COMPARE: z.coerce.number().int().positive().optional(),
  OPENROUTER_MAX_TOKENS_BOOTSTRAP: z.coerce.number().int().positive().optional(),

  OPENROUTER_PROVIDER_PIN: z.string().optional(),

  GLOSSARY_MAX_PROMPT_ENTRIES: z.coerce.number().int().positive().optional().default(500),
  TRUST_FORWARDED_IP: z
    .union([z.literal('1'), z.literal('true'), z.literal('0'), z.literal('false'), z.literal('')])
    .optional()
    .transform((v) => v === '1' || v === 'true'),
  ADMIN_API_KEY: z.string().optional(),
  DEMO_MODE: z
    .union([z.literal('1'), z.literal('true'), z.literal('0'), z.literal('false'), z.literal('')])
    .optional()
    .transform((v) => v === '1' || v === 'true'),
  DEMO_FIXTURES_PATH: z.string().optional().default('demo/seed/fixtures'),
});

export type Env = z.infer<typeof serverEnvSchema>;

const parsedEnv = serverEnvSchema.safeParse({
  NODE_ENV: process.env.NODE_ENV,
  DATABASE_URL: process.env.DATABASE_URL,
  REDIS_URL: process.env.REDIS_URL,
  TRANSLATION_PROVIDER: process.env.TRANSLATION_PROVIDER,
  TRANSLATION_DEFAULT_MODEL: process.env.TRANSLATION_DEFAULT_MODEL,

  OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
  OPENROUTER_DEFAULT_MODEL: process.env.OPENROUTER_DEFAULT_MODEL,
  DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
  DEEPSEEK_API_URL: process.env.DEEPSEEK_API_URL,
  CPA_KEY: process.env.CPA_KEY,
  CPA_API_URL: process.env.CPA_API_URL,
  OPENCODE_API_KEY:
    process.env.OPENCODE_API_KEY?.trim() || process.env.opencode_api_key?.trim() || undefined,
  OPENROUTER_TRANSLATE_MODEL: process.env.OPENROUTER_TRANSLATE_MODEL,
  OPENROUTER_SUMMARY_MODEL: process.env.OPENROUTER_SUMMARY_MODEL,
  OPENROUTER_EXTRACTION_MODEL: process.env.OPENROUTER_EXTRACTION_MODEL,
  OPENROUTER_TITLE_MODEL: process.env.OPENROUTER_TITLE_MODEL,
  OPENROUTER_COMPARE_MODEL: process.env.OPENROUTER_COMPARE_MODEL,
  OPENROUTER_BOOTSTRAP_MODEL: process.env.OPENROUTER_BOOTSTRAP_MODEL,
  OPENROUTER_REPAIR_ESCALATION_MODEL: process.env.OPENROUTER_REPAIR_ESCALATION_MODEL,

  OPENROUTER_REASONING_TRANSLATE: process.env.OPENROUTER_REASONING_TRANSLATE,
  OPENROUTER_REASONING_SUMMARY: process.env.OPENROUTER_REASONING_SUMMARY,
  OPENROUTER_REASONING_EXTRACTION: process.env.OPENROUTER_REASONING_EXTRACTION,
  OPENROUTER_REASONING_TITLE: process.env.OPENROUTER_REASONING_TITLE,
  OPENROUTER_REASONING_COMPARE: process.env.OPENROUTER_REASONING_COMPARE,
  OPENROUTER_REASONING_BOOTSTRAP: process.env.OPENROUTER_REASONING_BOOTSTRAP,

  OPENROUTER_MAX_TOKENS_TRANSLATE: process.env.OPENROUTER_MAX_TOKENS_TRANSLATE,
  OPENROUTER_MAX_TOKENS_SUMMARY: process.env.OPENROUTER_MAX_TOKENS_SUMMARY,
  OPENROUTER_MAX_TOKENS_EXTRACTION: process.env.OPENROUTER_MAX_TOKENS_EXTRACTION,
  OPENROUTER_MAX_TOKENS_TITLE: process.env.OPENROUTER_MAX_TOKENS_TITLE,
  OPENROUTER_MAX_TOKENS_COMPARE: process.env.OPENROUTER_MAX_TOKENS_COMPARE,
  OPENROUTER_MAX_TOKENS_BOOTSTRAP: process.env.OPENROUTER_MAX_TOKENS_BOOTSTRAP,

  OPENROUTER_PROVIDER_PIN: process.env.OPENROUTER_PROVIDER_PIN,

  GLOSSARY_MAX_PROMPT_ENTRIES: process.env.GLOSSARY_MAX_PROMPT_ENTRIES,
  TRUST_FORWARDED_IP: process.env.TRUST_FORWARDED_IP,
  ADMIN_API_KEY: process.env.ADMIN_API_KEY,
  DEMO_MODE: process.env.DEMO_MODE,
  DEMO_FIXTURES_PATH: process.env.DEMO_FIXTURES_PATH,
});

if (!parsedEnv.success) {
  console.error('Invalid environment configuration', parsedEnv.error.flatten().fieldErrors);
  throw new Error('Environment validation failed');
}

export const env = parsedEnv.data;

export function requireCpaApiUrl(value: string | undefined): string {
  const url = value?.trim().replace(/\/+$/u, '');
  if (!url) throw new Error('CPA_API_URL is not configured');
  return url;
}

const PROVIDER_DEFAULT_MODELS: Record<TranslationRuntimeProviderKind, string> = {
  cpa: 'muse-spark-1.3-contributor',
  'deepseek-native': 'deepseek/deepseek-v4-flash',
  openrouter: 'deepseek/deepseek-v4-flash',
  'opencode-go': NOCTURNE_TRANSLATION_MODEL,
};

export function resolveInstanceModel(...candidates: (string | null | undefined)[]): string {
  for (const candidate of [
    ...candidates,
    env.TRANSLATION_DEFAULT_MODEL,
    env.OPENROUTER_DEFAULT_MODEL,
  ]) {
    const model = candidate?.trim();
    if (model && isModelForTranslationProvider(model, env.TRANSLATION_PROVIDER)) return model;
  }
  return PROVIDER_DEFAULT_MODELS[env.TRANSLATION_PROVIDER];
}

export type ModelWorkload =
  'summary' | 'extraction' | 'title' | 'translate' | 'compare' | 'bootstrap' | 'default';

export type ReasoningEffort = 'off' | 'low' | 'high' | 'xhigh';

export interface WorkloadProfile {
  modelName: string;
  reasoning: ReasoningEffort;
  maxTokens: number;
}

export type ExpectedTranslationProvider = TranslationRuntimeProviderKind;
export type DeepSeekNativeReasoningEffort = 'off' | 'low' | 'high' | 'max';
export type ProviderEffectiveReasoningEffort = DeepSeekNativeReasoningEffort | 'medium' | null;

export interface RuntimeWorkloadProfile extends WorkloadProfile {
  expectedProvider: ExpectedTranslationProvider;

  providerEffectiveReasoning: ProviderEffectiveReasoningEffort;
}

type WorkloadKey = Exclude<ModelWorkload, 'default'>;

const WORKLOAD_DEFAULTS: Record<WorkloadKey, { reasoning: ReasoningEffort; maxTokens: number }> = {
  translate: { reasoning: 'off', maxTokens: 4096 },
  title: { reasoning: 'off', maxTokens: 1024 },
  summary: { reasoning: 'off', maxTokens: 2048 },
  extraction: { reasoning: 'low', maxTokens: 4096 },
  compare: { reasoning: 'high', maxTokens: 8192 },
  bootstrap: { reasoning: 'high', maxTokens: 8192 },
};

const ENV_MODEL_KEY: Record<WorkloadKey, keyof Env> = {
  translate: 'OPENROUTER_TRANSLATE_MODEL',
  summary: 'OPENROUTER_SUMMARY_MODEL',
  extraction: 'OPENROUTER_EXTRACTION_MODEL',
  title: 'OPENROUTER_TITLE_MODEL',
  compare: 'OPENROUTER_COMPARE_MODEL',
  bootstrap: 'OPENROUTER_BOOTSTRAP_MODEL',
};

const ENV_REASONING_KEY: Record<WorkloadKey, keyof Env> = {
  translate: 'OPENROUTER_REASONING_TRANSLATE',
  summary: 'OPENROUTER_REASONING_SUMMARY',
  extraction: 'OPENROUTER_REASONING_EXTRACTION',
  title: 'OPENROUTER_REASONING_TITLE',
  compare: 'OPENROUTER_REASONING_COMPARE',
  bootstrap: 'OPENROUTER_REASONING_BOOTSTRAP',
};

const ENV_MAX_TOKENS_KEY: Record<WorkloadKey, keyof Env> = {
  translate: 'OPENROUTER_MAX_TOKENS_TRANSLATE',
  summary: 'OPENROUTER_MAX_TOKENS_SUMMARY',
  extraction: 'OPENROUTER_MAX_TOKENS_EXTRACTION',
  title: 'OPENROUTER_MAX_TOKENS_TITLE',
  compare: 'OPENROUTER_MAX_TOKENS_COMPARE',
  bootstrap: 'OPENROUTER_MAX_TOKENS_BOOTSTRAP',
};

function workloadKey(workload: ModelWorkload): WorkloadKey {
  return workload === 'default' ? 'translate' : workload;
}

export function resolveModel(workload: ModelWorkload = 'default'): string {
  const key = workloadKey(workload);
  const override = env[ENV_MODEL_KEY[key]] as string | undefined;
  return override || env.OPENROUTER_DEFAULT_MODEL;
}

export function resolveWorkloadProfile(workload: ModelWorkload): WorkloadProfile {
  const key = workloadKey(workload);
  const defaults = WORKLOAD_DEFAULTS[key];
  const reasoningOverride = env[ENV_REASONING_KEY[key]] as ReasoningEffort | undefined;
  const maxTokensOverride = env[ENV_MAX_TOKENS_KEY[key]] as number | undefined;
  return {
    modelName: resolveModel(workload),
    reasoning: reasoningOverride ?? defaults.reasoning,
    maxTokens: maxTokensOverride ?? defaults.maxTokens,
  };
}

export function resolveDeepSeekNativeReasoningEffort(
  effort: ReasoningEffort
): DeepSeekNativeReasoningEffort {
  return effort === 'xhigh' ? 'max' : effort;
}

function resolveCpaEffectiveReasoning(
  modelName: string,
  reasoning: ReasoningEffort
): ProviderEffectiveReasoningEffort {
  if (modelName === 'deepseek-v4-flash' || modelName === 'deepseek-v4-pro') {
    return reasoning === 'low' ? 'high' : resolveDeepSeekNativeReasoningEffort(reasoning);
  }
  if (modelName === 'kimi-k3' || modelName === 'kimi-k3-256k') {
    if (reasoning === 'off') return null;
    return reasoning === 'xhigh' ? 'max' : reasoning;
  }
  if (modelName === 'qwen3.8-max-preview') {
    return reasoning === 'low' ? 'low' : null;
  }
  if (modelName === 'grok-4.5') {
    if (reasoning === 'off') return null;
    return reasoning === 'xhigh' ? 'high' : reasoning;
  }
  return null;
}

export function resolveRuntimeWorkloadProfile(
  workload: ModelWorkload,
  modelNameOverride?: string | null,
  providerPreference: TranslationProviderPreference = 'auto'
): RuntimeWorkloadProfile {
  const requestedProfile = resolveWorkloadProfile(workload);
  const modelName = modelNameOverride?.trim() || requestedProfile.modelName;
  const profile = { ...requestedProfile, modelName };
  const expectedProvider: ExpectedTranslationProvider =
    providerPreference !== 'auto'
      ? providerPreference
      : openCodeGoModelId(profile.modelName)
        ? 'opencode-go'
        : profile.modelName.startsWith('deepseek/') && env.DEEPSEEK_API_KEY
          ? 'deepseek-native'
          : !profile.modelName.includes('/') && env.CPA_KEY
            ? 'cpa'
            : 'openrouter';
  return {
    ...profile,
    expectedProvider,
    providerEffectiveReasoning:
      expectedProvider === 'deepseek-native'
        ? resolveDeepSeekNativeReasoningEffort(profile.reasoning)
        : expectedProvider === 'cpa'
          ? resolveCpaEffectiveReasoning(profile.modelName, profile.reasoning)
          : expectedProvider === 'opencode-go'
            ? resolveOpenCodeGoReasoning(profile.modelName, profile.reasoning)
            : null,
  };
}

export function providerHintFor(modelName: string): { only: string[] } | undefined {
  const override = env.OPENROUTER_PROVIDER_PIN;
  if (override !== undefined) {
    const list = override
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    return list.length > 0 ? { only: list } : undefined;
  }
  if (modelName.startsWith('deepseek/')) {
    return { only: ['DeepSeek'] };
  }
  return undefined;
}

export function buildOpenRouterRoutingBody(
  workload: ModelWorkload,
  modelName: string
): Record<string, unknown> {
  const profile = resolveWorkloadProfile(workload);
  return buildOpenRouterRoutingBodyForPolicy({
    reasoning: profile.reasoning,
    providerHint: providerHintFor(modelName) ?? null,
  });
}

export function buildOpenRouterRoutingBodyForPolicy(input: {
  reasoning: ReasoningEffort;
  providerHint: { only: string[] } | null;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (input.providerHint) body.provider = input.providerHint;
  if (input.reasoning !== 'off') {
    body.reasoning = { effort: input.reasoning };
  } else {
    body.reasoning = { effort: 'none', exclude: true };
  }
  return body;
}
