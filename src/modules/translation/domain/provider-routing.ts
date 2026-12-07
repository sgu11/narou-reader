export const TRANSLATION_RUNTIME_PROVIDER_KINDS = [
  'deepseek-native',
  'openrouter',
  'cpa',
  'opencode-go',
] as const;

export const TRANSLATION_PROVIDER_PREFERENCES = [
  'auto',
  ...TRANSLATION_RUNTIME_PROVIDER_KINDS,
] as const;

export const OPENCODE_GO_MODEL_PREFIX = 'opencode-go/';
export const NOCTURNE_TRANSLATION_MODEL = 'opencode-go/deepseek-v4.1-flash';
export const OPENCODE_GO_MUSE_MODEL = 'opencode-go/muse-spark-1.3-contributor';

export type OpenCodeGoReasoning = 'off' | 'low' | 'medium' | 'high' | 'xhigh';

export function resolveOpenCodeGoReasoning(modelName: string, reasoning: OpenCodeGoReasoning) {
  if (modelName === OPENCODE_GO_MUSE_MODEL) {
    if (reasoning === 'xhigh') return 'high';
    return reasoning === 'off' ? 'low' : reasoning;
  }
  if (reasoning === 'xhigh') return 'max';
  return reasoning === 'medium' ? 'high' : reasoning;
}

export function openCodeGoModelId(modelName: string): string | undefined {
  if (!modelName.startsWith(OPENCODE_GO_MODEL_PREFIX)) return undefined;
  return modelName.slice(OPENCODE_GO_MODEL_PREFIX.length) || undefined;
}

export type TranslationProviderPreference = (typeof TRANSLATION_PROVIDER_PREFERENCES)[number];

export type TranslationRuntimeProviderKind = (typeof TRANSLATION_RUNTIME_PROVIDER_KINDS)[number];

export function isTranslationRuntimeProviderKind(
  value: unknown
): value is TranslationRuntimeProviderKind {
  return (
    typeof value === 'string' &&
    (TRANSLATION_RUNTIME_PROVIDER_KINDS as readonly string[]).includes(value)
  );
}

export function isModelForTranslationProvider(
  model: string,
  provider: TranslationRuntimeProviderKind
): boolean {
  if (provider === 'opencode-go')
    return model === NOCTURNE_TRANSLATION_MODEL || model === OPENCODE_GO_MUSE_MODEL;
  if (openCodeGoModelId(model)) return false;
  if (provider === 'deepseek-native') return model.startsWith('deepseek/');
  if (provider === 'openrouter') return model.includes('/');
  return !model.includes('/');
}

export function lockedEpisodeTranslationModel(sourceSite: string | undefined): string | undefined {
  return sourceSite === 'nocturne' ? NOCTURNE_TRANSLATION_MODEL : undefined;
}

export const DEFAULT_TRANSLATION_PROVIDER_PREFERENCE = 'auto' as const;

export function isTranslationProviderPreference(
  value: unknown
): value is TranslationProviderPreference {
  return (
    typeof value === 'string' &&
    (TRANSLATION_PROVIDER_PREFERENCES as readonly string[]).includes(value)
  );
}

/**
 * An explicit provider uses the saved base model for unspecified workloads. Auto uses the
 * host’s workload defaults.
 */
export function resolveProviderScopedWorkloadModel(input: {
  providerPreference: TranslationProviderPreference;
  baseModelName: string;
  autoModelName: string;
  workloadModelOverride?: string | null;
}): string {
  const override = input.workloadModelOverride?.trim();
  if (override) return override;
  return input.providerPreference === 'auto' ? input.autoModelName : input.baseModelName;
}
