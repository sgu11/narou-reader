import {
  env,
  resolveInstanceModel,
  resolveRuntimeWorkloadProfile,
  type ModelWorkload,
} from '@/lib/env';
import type { TranslationRuntimeProviderKind } from '../domain/provider-routing';
import {
  resolveProviderKind,
  type TranslationProviderKind,
} from '../infra/translation-provider-factory';
import { buildCpaRequestContract } from '../infra/cpa-contract';
import { isSupportedTranslationModel } from '../infra/model-catalog';
import { getServerModelSettings } from './server-model-settings';

function readWorkloadOverride(value: unknown, workload: ModelWorkload): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const candidate = (value as Record<string, unknown>)[workload];
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : undefined;
}

export interface ResolvedServerWorkloadRuntime {
  providerPreference: TranslationRuntimeProviderKind;
  providerKind: TranslationProviderKind;
  modelName: string;
  profile: ReturnType<typeof resolveRuntimeWorkloadProfile>;
}

interface WorkloadSelectionInput {
  workload: ModelWorkload;
  modelOverride?: string | null;
}

export async function resolveServerWorkloadSelection(input: WorkloadSelectionInput) {
  const settings = await getServerModelSettings();
  const providerPreference = env.TRANSLATION_PROVIDER;
  const modelOverride = input.modelOverride?.trim();
  const modelName =
    modelOverride ||
    resolveInstanceModel(
      readWorkloadOverride(settings?.workloadOverrides, input.workload),
      settings?.modelName
    );
  return { providerPreference, modelName };
}

export async function resolveServerWorkloadRuntime(
  input: WorkloadSelectionInput
): Promise<ResolvedServerWorkloadRuntime> {
  const { providerPreference, modelName } = await resolveServerWorkloadSelection(input);
  if (
    input.modelOverride?.trim() &&
    !(await isSupportedTranslationModel(modelName, providerPreference))
  ) {
    throw new Error(`Unknown translation model for provider ${providerPreference}: ${modelName}`);
  }
  const providerKind = resolveProviderKind({
    modelName,
    deepSeekApiKey: env.DEEPSEEK_API_KEY,
    openRouterApiKey: env.OPENROUTER_API_KEY,
    cpaApiKey: env.CPA_KEY,
    openCodeGoApiKey: env.OPENCODE_API_KEY,
    providerPreference,
  });
  const profile = resolveRuntimeWorkloadProfile(input.workload, modelName, providerPreference);
  if (providerKind === 'cpa') {
    buildCpaRequestContract({
      workload: input.workload,
      modelName,
      messages: [],
      reasoning: profile.reasoning,
      temperature: 0,
      maxTokens: profile.maxTokens,
    });
  }
  return {
    providerPreference,
    providerKind,
    modelName,
    profile,
  };
}
