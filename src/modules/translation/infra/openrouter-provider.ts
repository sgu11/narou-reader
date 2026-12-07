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
import { extractUsageTelemetry, recordOpenRouterError } from '@/lib/ops-metrics';
import {
  buildOpenRouterRoutingBody,
  buildOpenRouterRoutingBodyForPolicy,
  env,
  resolveWorkloadProfile,
} from '@/lib/env';
import { resolveEpisodeOutputTokenBudget } from './episode-output-budget';

export class OpenRouterProvider implements TranslationProvider {
  readonly provider = 'openrouter';
  readonly modelName: string;
  private apiKey: string;
  private globalPrompt: string;
  private glossary: string;
  private sessionId?: string;
  private runtimeProfile?: FrozenTranslationRuntimeProfile;

  constructor(
    apiKey: string,
    modelName?: string,
    globalPrompt?: string,
    glossary?: string,
    sessionId?: string,
    runtimeProfile?: FrozenTranslationRuntimeProfile
  ) {
    this.apiKey = apiKey;
    this.modelName = modelName ?? env.OPENROUTER_DEFAULT_MODEL;
    this.globalPrompt = globalPrompt ?? '';
    this.glossary = glossary ?? '';
    this.sessionId = sessionId;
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

    const builtMessages = buildEpisodeTranslationMessages(
      this.buildSystemPrompt(mode),
      request,
      contextSummary
    );
    const messages: Array<Record<string, unknown>> = builtMessages.map((msg, idx) => {
      if (idx === 0 && msg.role === 'system' && this.modelName.startsWith('anthropic/')) {
        return { ...msg, cache_control: { type: 'ephemeral' } };
      }
      return { ...msg };
    });

    const sourceChars = request.sourceText.length;
    const profile = this.runtimeProfile ?? resolveWorkloadProfile('translate');
    const temperature = resolveTranslationTemperature(this.modelName, profile.reasoning, request);
    let currentMaxTokens = resolveEpisodeOutputTokenBudget(sourceChars, profile.maxTokens);
    const routingBody = this.runtimeProfile
      ? buildOpenRouterRoutingBodyForPolicy({
          reasoning: profile.reasoning,
          providerHint: this.runtimeProfile.openRouterProviderHint,
        })
      : buildOpenRouterRoutingBody('translate', this.modelName);
    const MAX_TRUNCATION_RETRIES = 2;
    let truncationRetries = 0;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        signal: AbortSignal.timeout(180_000),
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://github.com/sgu11/narou-reader',
          'X-Title': 'Shosetu Reader',
        },
        body: JSON.stringify({
          model: this.modelName,
          messages,
          temperature,
          max_tokens: currentMaxTokens,
          ...(this.sessionId ? { session_id: this.sessionId } : {}),
          ...routingBody,
        }),
      });

      if (!res.ok) {
        const errorBody = await res.text();
        await recordOpenRouterError('translation.episode', res.status);
        if (RETRYABLE.has(res.status) && attempt < maxRetries) {
          const base = res.status === 429 ? 5000 : 1000;
          const delay = base * Math.pow(2, attempt) + Math.floor(Math.random() * 1000);
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        throw new Error(`OpenRouter API error ${res.status}: ${errorBody.slice(0, 200)}`);
      }

      const raw = await res.text();
      let data: {
        model?: string;
        choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
        usage?: Record<string, unknown> & {
          prompt_tokens?: number;
          completion_tokens?: number;
          cached_tokens?: number;
          cache_read_input_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number };
        };
      };
      try {
        data = JSON.parse(raw);
      } catch {
        throw new Error(`OpenRouter returned non-JSON ${res.status} body: ${raw.slice(0, 200)}`);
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
        throw new Error(`No translation content in OpenRouter response (${diag})`);
      }

      if (
        finishReason === 'length' &&
        truncationRetries < MAX_TRUNCATION_RETRIES &&
        attempt < maxRetries
      ) {
        logger.warn('OpenRouter finish_reason=length — retrying with doubled max_tokens', {
          model: this.modelName,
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
        logger.warn('OpenRouter finish_reason=length — exhausted truncation or attempt retries', {
          model: this.modelName,
          finalMaxTokens: currentMaxTokens,
          sourceChars: request.sourceText.length,
          outputTokens: data.usage?.completion_tokens,
          chunkLabel: request.chunkLabel,
        });
      }

      const telemetry = extractUsageTelemetry(data.usage);
      const legacyCached =
        data.usage?.cached_tokens ?? data.usage?.prompt_tokens_details?.cached_tokens ?? null;
      const cacheHitTokens = telemetry.cacheHitTokens ?? legacyCached;
      const cacheWriteTokens = telemetry.cacheWriteTokens;
      if (cacheHitTokens != null && cacheHitTokens > 0) {
        logger.info('Prompt cache hit', {
          model: this.modelName,
          cacheHitTokens,
          totalInputTokens: data.usage?.prompt_tokens,
        });
      }
      if (cacheWriteTokens != null && cacheWriteTokens > 0) {
        logger.info('Prompt cache write', {
          model: this.modelName,
          cacheWriteTokens,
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
        cacheWriteTokens,
        cacheMissTokens: telemetry.cacheMissTokens,
        reasoningTokens: telemetry.reasoningTokens,
        finishReason,
      };
    }

    throw new Error('Max retries exceeded');
  }
}
