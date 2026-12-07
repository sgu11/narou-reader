import type { FrozenTranslationRuntimeProfile, TranslationProvider } from '../domain/provider';
import { env, type ModelWorkload } from '@/lib/env';
import {
  validateOpenRouterReasoningProfile,
  type OpenRouterReasoningValidationResult,
} from './model-catalog';
import { OpenRouterProvider } from './openrouter-provider';
import { DeepSeekProvider } from './deepseek-provider';
import { CpaProvider } from './cpa-provider';
import { OpenCodeGoProvider } from './opencode-go-provider';
import { buildCpaRequestContract } from './cpa-contract';
import {
  isModelForTranslationProvider,
  openCodeGoModelId,
  type TranslationProviderPreference,
  type TranslationRuntimeProviderKind,
} from '../domain/provider-routing';

export type TranslationProviderKind = TranslationRuntimeProviderKind;

/** Durable work uses its captured provider and requires that provider to remain configured. */
export function requireInstanceProvider(
  requested?: TranslationProviderKind
): TranslationProviderKind {
  const provider = env.TRANSLATION_PROVIDER;
  if (requested && requested !== provider) {
    throw new Error(
      `Translation provider ${requested} is disabled on this instance (uses ${provider})`
    );
  }
  return provider;
}
export interface TranslationProviderOptions {
  userId?: string;
  sessionId?: string;
  providerKind?: TranslationProviderKind;
  runtimeProfile?: FrozenTranslationRuntimeProfile;
}

export type FrozenTranslationRuntimeProfileValidationResult =
  OpenRouterReasoningValidationResult | { status: 'not-applicable' };

export function resolveProviderKind(input: {
  modelName: string;
  deepSeekApiKey?: string;
  openRouterApiKey?: string;
  cpaApiKey?: string;
  openCodeGoApiKey?: string;
  providerPreference?: TranslationProviderPreference;
}): TranslationProviderKind {
  const preference = input.providerPreference ?? 'auto';
  const goModelId = openCodeGoModelId(input.modelName);
  if (preference === 'opencode-go' || (preference === 'auto' && goModelId)) {
    if (!input.openCodeGoApiKey) throw new Error('OPENCODE_API_KEY is not configured');
    if (!goModelId) {
      throw new Error(`Model "${input.modelName}" is not an OpenCode Go model`);
    }
    if (!isModelForTranslationProvider(input.modelName, 'opencode-go')) {
      throw new Error(`Unsupported OpenCode Go translation model: ${input.modelName}`);
    }
    return 'opencode-go';
  }
  if (goModelId) throw new Error(`Model "${input.modelName}" requires OpenCode Go`);
  if (input.providerPreference && input.providerPreference !== 'auto') {
    if (input.providerPreference === 'deepseek-native') {
      if (!input.deepSeekApiKey) throw new Error('DEEPSEEK_API_KEY is not configured');
      if (!input.modelName.startsWith('deepseek/')) {
        throw new Error(`Model "${input.modelName}" is not a native DeepSeek model`);
      }
      return 'deepseek-native';
    }
    if (input.providerPreference === 'openrouter') {
      if (!input.openRouterApiKey) throw new Error('OPENROUTER_API_KEY is not configured');
      return 'openrouter';
    }
    if (!input.cpaApiKey) throw new Error('CPA_KEY is not configured');
    return 'cpa';
  }
  if (input.modelName.startsWith('deepseek/') && input.deepSeekApiKey) {
    return 'deepseek-native';
  }
  if (input.openRouterApiKey) {
    if (!input.modelName.includes('/') && input.cpaApiKey) return 'cpa';
    return 'openrouter';
  }
  if (input.cpaApiKey && !input.modelName.includes('/')) return 'cpa';
  if (input.modelName.startsWith('deepseek/')) {
    throw new Error('DEEPSEEK_API_KEY or OPENROUTER_API_KEY is required for deepseek models');
  }
  throw new Error('OPENROUTER_API_KEY or CPA_KEY is not configured');
}

export async function validateFrozenTranslationRuntimeProfile(input: {
  modelName: string;
  runtimeProfile: Pick<FrozenTranslationRuntimeProfile, 'reasoning'>;
  providerKind?: TranslationProviderKind;
}): Promise<FrozenTranslationRuntimeProfileValidationResult> {
  return validateFrozenWorkloadRuntimeProfile({
    ...input,
    workload: 'translate',
  });
}

export async function validateFrozenWorkloadRuntimeProfile(input: {
  workload: ModelWorkload;
  modelName: string;
  runtimeProfile: Pick<FrozenTranslationRuntimeProfile, 'reasoning'>;
  providerKind?: TranslationProviderKind;
}): Promise<FrozenTranslationRuntimeProfileValidationResult> {
  const providerKind = requireInstanceProvider(input.providerKind);
  if (providerKind === 'cpa') {
    buildCpaRequestContract({
      workload: input.workload,
      modelName: input.modelName,
      messages: [],
      reasoning: input.runtimeProfile.reasoning,
      temperature: 0.3,
      maxTokens: 1,
    });
    return { status: 'validated' };
  }
  if (providerKind !== 'openrouter') return { status: 'not-applicable' };

  return validateOpenRouterReasoningProfile({
    modelName: input.modelName,
    reasoning: input.runtimeProfile.reasoning,
    workload: input.workload,
  });
}

export function createTranslationProvider(
  modelName: string,
  globalPrompt?: string,
  glossary?: string,
  options?: TranslationProviderOptions
): TranslationProvider {
  const kind = requireInstanceProvider(options?.providerKind);
  if (kind === 'opencode-go') {
    if (!env.OPENCODE_API_KEY) throw new Error('OPENCODE_API_KEY is not configured');
    return new OpenCodeGoProvider(
      env.OPENCODE_API_KEY,
      modelName,
      globalPrompt,
      glossary,
      options?.sessionId,
      options?.runtimeProfile
    );
  }
  if (kind === 'deepseek-native') {
    if (!env.DEEPSEEK_API_KEY) {
      throw new Error('DEEPSEEK_API_KEY is not configured');
    }
    return new DeepSeekProvider(
      env.DEEPSEEK_API_KEY,
      modelName,
      globalPrompt,
      glossary,
      undefined,
      options?.userId,
      options?.runtimeProfile
    );
  }
  if (kind === 'cpa') {
    if (!env.CPA_KEY) {
      throw new Error('CPA_KEY is not configured');
    }
    return new CpaProvider(env.CPA_KEY, modelName, globalPrompt, glossary, options?.runtimeProfile);
  }
  if (!env.OPENROUTER_API_KEY) {
    throw new Error('OPENROUTER_API_KEY is not configured');
  }
  return new OpenRouterProvider(
    env.OPENROUTER_API_KEY,
    modelName,
    globalPrompt,
    glossary,
    options?.sessionId,
    options?.runtimeProfile
  );
}
