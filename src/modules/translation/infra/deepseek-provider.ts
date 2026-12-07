import {
  buildTranslationSystemPrompt,
  resolveTranslationPromptMode,
  type TranslationPromptMode,
} from '../domain/translation-system-prompt';
import type {
  FrozenTranslationRuntimeProfile,
  TranslationProvider,
  TranslationRequest,
  TranslationResult,
} from '../domain/provider';
import {
  buildEpisodeTranslationMessages,
  finalizeProviderTranslationOutput,
  resolveTranslationTemperature,
} from '../domain/translation-prompt-contract';
import { logger } from '@/lib/logger';
import { extractUsageTelemetry, recordLlmProviderError } from '@/lib/ops-metrics';
import {
  env,
  resolveDeepSeekNativeReasoningEffort,
  resolveWorkloadProfile,
  type ReasoningEffort,
} from '@/lib/env';
import { resolveEpisodeOutputTokenBudget } from './episode-output-budget';

export function nativeModelId(modelName: string): string {
  const id = modelName.startsWith('deepseek/') ? modelName.slice('deepseek/'.length) : modelName;
  return id === 'deepseek-v4-flash' ? 'deepseek-flash' : id;
}

export class DeepSeekProvider implements TranslationProvider {
  readonly provider = 'deepseek-native';
  readonly modelName: string;
  private apiKey: string;
  private baseUrl: string;
  private globalPrompt: string;
  private glossary: string;
  private userId?: string;
  private runtimeProfile?: FrozenTranslationRuntimeProfile;

  constructor(
    apiKey: string,
    modelName: string,
    globalPrompt?: string,
    glossary?: string,
    baseUrl?: string,
    userId?: string,
    runtimeProfile?: FrozenTranslationRuntimeProfile
  ) {
    this.apiKey = apiKey;
    this.modelName = modelName;
    this.globalPrompt = globalPrompt ?? '';
    this.glossary = glossary ?? '';
    this.baseUrl = baseUrl ?? env.DEEPSEEK_API_URL;
    this.userId = normalizeDeepSeekUserId(userId);
    this.runtimeProfile = runtimeProfile;
  }

  buildSystemPrompt(mode: TranslationPromptMode = 'translate'): string {
    return buildTranslationSystemPrompt(this.globalPrompt, this.glossary, { mode });
  }

  async translate(
    request: TranslationRequest,
    contextSummary?: string
  ): Promise<TranslationResult> {
    const maxRetries = request.singleAttempt ? 0 : 3;
    const RETRYABLE = new Set([429, 502, 503, 504]);
    const mode = resolveTranslationPromptMode(request);
    const messages = buildEpisodeTranslationMessages(
      this.buildSystemPrompt(mode),
      request,
      contextSummary
    );

    const sourceChars = request.sourceText.length;
    const profile = this.runtimeProfile ?? resolveWorkloadProfile('translate');
    const temperature = resolveTranslationTemperature(this.modelName, profile.reasoning, request);
    let currentMaxTokens = resolveEpisodeOutputTokenBudget(sourceChars, profile.maxTokens);
    const MAX_TRUNCATION_RETRIES = 2;
    let truncationRetries = 0;

    const reasoningBody = buildDeepSeekReasoningBody(profile.reasoning);
    const nativeModel = nativeModelId(this.modelName);

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(180_000),
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: nativeModel,
          messages,
          ...(profile.reasoning === 'off' ? { temperature } : {}),
          max_tokens: currentMaxTokens,
          ...(this.userId ? { user_id: this.userId } : {}),
          ...reasoningBody,
        }),
      });

      if (!res.ok) {
        const errorBody = await res.text();
        await recordLlmProviderError('deepseek-native', 'translation.episode', res.status);
        if (RETRYABLE.has(res.status) && attempt < maxRetries) {
          const base = res.status === 429 ? 5000 : 1000;
          const delay = base * Math.pow(2, attempt) + Math.floor(Math.random() * 1000);
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        throw new Error(`DeepSeek API error ${res.status}: ${errorBody.slice(0, 200)}`);
      }

      const raw = await res.text();
      let data: {
        model?: string;
        choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
        usage?: Record<string, unknown> & {
          prompt_tokens?: number;
          completion_tokens?: number;
          prompt_cache_hit_tokens?: number;
          prompt_cache_miss_tokens?: number;
        };
      };
      try {
        data = JSON.parse(raw);
      } catch {
        throw new Error(`DeepSeek returned non-JSON ${res.status} body: ${raw.slice(0, 200)}`);
      }
      const content = data.choices?.[0]?.message?.content;
      const finishReason = data.choices?.[0]?.finish_reason as string | undefined;

      if (!content) {
        const diag = `finish_reason=${finishReason ?? 'null'} choices=${data.choices?.length ?? 0}`;
        if ((finishReason === undefined || finishReason === 'error') && attempt < maxRetries) {
          const delay = 2000 * Math.pow(2, attempt) + Math.floor(Math.random() * 1000);
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        throw new Error(`No translation content in DeepSeek response (${diag})`);
      }

      if (
        finishReason === 'length' &&
        truncationRetries < MAX_TRUNCATION_RETRIES &&
        attempt < maxRetries
      ) {
        logger.warn('DeepSeek finish_reason=length — retrying with doubled max_tokens', {
          model: nativeModel,
          attempt: truncationRetries,
          previousMaxTokens: currentMaxTokens,
          nextMaxTokens: Math.min(currentMaxTokens * 2, 131072),
          sourceChars: request.sourceText.length,
          outputTokens: data.usage?.completion_tokens,
          chunkLabel: request.chunkLabel,
        });
        truncationRetries += 1;
        currentMaxTokens = Math.min(currentMaxTokens * 2, 131072);
        continue;
      }
      if (finishReason === 'length') {
        logger.warn('DeepSeek finish_reason=length — exhausted truncation or attempt retries', {
          model: nativeModel,
          finalMaxTokens: currentMaxTokens,
          sourceChars: request.sourceText.length,
          outputTokens: data.usage?.completion_tokens,
          chunkLabel: request.chunkLabel,
        });
      }

      const telemetry = extractUsageTelemetry(data.usage);
      const cacheHitTokens = telemetry.cacheHitTokens;
      if (cacheHitTokens != null && cacheHitTokens > 0) {
        logger.info('DeepSeek prompt cache hit', {
          model: nativeModel,
          cacheHitTokens,
          totalInputTokens: data.usage?.prompt_tokens,
        });
      }

      const finalized = finalizeProviderTranslationOutput(content, request);
      return {
        translatedText: finalized.translatedText,
        ...(finalized.missingIndexedLineIds
          ? { missingIndexedLineIds: finalized.missingIndexedLineIds }
          : {}),
        provider: this.provider,
        modelName: this.modelName,
        returnedModelName:
          typeof data.model === 'string' && data.model.trim() ? data.model.trim() : undefined,
        inputTokens: data.usage?.prompt_tokens ?? undefined,
        outputTokens: data.usage?.completion_tokens ?? undefined,
        cacheHitTokens,
        // DeepSeek reports cache hits and misses. Its implicit cache has no write surcharge.
        cacheWriteTokens: null,
        cacheMissTokens: telemetry.cacheMissTokens,
        reasoningTokens: telemetry.reasoningTokens,
        finishReason,
      };
    }

    throw new Error('Max retries exceeded');
  }
}

export function buildDeepSeekReasoningBody(effort: ReasoningEffort): Record<string, unknown> {
  const effectiveEffort = resolveDeepSeekNativeReasoningEffort(effort);
  if (effectiveEffort === 'off') {
    return { thinking: { type: 'disabled' } };
  }
  return {
    thinking: { type: 'enabled' },
    reasoning_effort: effectiveEffort,
  };
}

export function normalizeDeepSeekUserId(input: string | undefined): string | undefined {
  const value = input
    ?.trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 512);
  return value && value.length > 0 ? value : undefined;
}
