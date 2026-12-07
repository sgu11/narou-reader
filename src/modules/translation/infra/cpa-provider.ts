import {
  buildTranslationSystemPrompt,
  resolveTranslationPromptMode,
  type TranslationPromptMode,
} from '../domain/translation-system-prompt';
import { env, requireCpaApiUrl, resolveWorkloadProfile } from '@/lib/env';
import { logger } from '@/lib/logger';
import { extractUsageTelemetry } from '@/lib/ops-metrics';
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
import { callCpaCompletion } from './cpa-client';
import { cpaModelAcceptsMaxTokens, CpaModelContractError } from './cpa-contract';
import { resolveEpisodeOutputTokenBudget } from './episode-output-budget';

function shouldRetry(error: unknown): boolean {
  if (error instanceof CpaModelContractError) return false;
  if (!(error instanceof Error)) return true;
  const status = error.message.match(/CPA API error (\d{3})/)?.[1];
  return !status || ['429', '502', '503', '504'].includes(status);
}

export class CpaProvider implements TranslationProvider {
  readonly provider = 'cpa';
  readonly modelName: string;

  constructor(
    private readonly apiKey: string,
    modelName: string,
    private readonly globalPrompt = '',
    private readonly glossary = '',
    private readonly runtimeProfile?: FrozenTranslationRuntimeProfile
  ) {
    this.modelName = modelName;
  }

  buildSystemPrompt(mode: TranslationPromptMode = 'translate'): string {
    return buildTranslationSystemPrompt(this.globalPrompt, this.glossary, { mode });
  }

  async translate(
    request: TranslationRequest,
    contextSummary?: string
  ): Promise<TranslationResult> {
    const apiUrl = requireCpaApiUrl(env.CPA_API_URL);
    const profile = this.runtimeProfile ?? resolveWorkloadProfile('translate');
    const mode = resolveTranslationPromptMode(request);
    const messages = buildEpisodeTranslationMessages(
      this.buildSystemPrompt(mode),
      request,
      contextSummary
    );
    const temperature = resolveTranslationTemperature(this.modelName, profile.reasoning, request);
    let maxTokens = resolveEpisodeOutputTokenBudget(request.sourceText.length, profile.maxTokens);
    const maxRetries = request.singleAttempt ? 0 : 3;
    let truncationRetries = 0;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const completion = await callCpaCompletion({
          operation: 'translation.episode',
          workload: 'translate',
          apiKey: this.apiKey,
          apiUrl,
          modelName: this.modelName,
          messages,
          reasoning: profile.reasoning,
          temperature,
          maxTokens,
          timeoutMs: 180_000,
        });
        if (
          completion.finishReason === 'length' &&
          cpaModelAcceptsMaxTokens(this.modelName) &&
          truncationRetries < 2 &&
          attempt < maxRetries
        ) {
          const nextMaxTokens = Math.min(maxTokens * 2, 131_072);
          logger.warn('CPA finish_reason=length — retrying with a larger output budget', {
            model: this.modelName,
            previousMaxTokens: maxTokens,
            nextMaxTokens,
            chunkLabel: request.chunkLabel,
          });
          maxTokens = nextMaxTokens;
          truncationRetries += 1;
          continue;
        }
        const telemetry = extractUsageTelemetry(completion.usage);
        const finalized = finalizeProviderTranslationOutput(completion.content, request);
        return {
          translatedText: finalized.translatedText,
          ...(finalized.missingIndexedLineIds
            ? { missingIndexedLineIds: finalized.missingIndexedLineIds }
            : {}),
          provider: this.provider,
          modelName: this.modelName,
          returnedModelName: completion.returnedModelName,
          inputTokens: completion.usage?.prompt_tokens,
          outputTokens: completion.usage?.completion_tokens,
          cacheHitTokens: telemetry.cacheHitTokens,
          cacheWriteTokens: telemetry.cacheWriteTokens,
          cacheMissTokens: telemetry.cacheMissTokens,
          reasoningTokens: telemetry.reasoningTokens,
          finishReason: completion.finishReason,
        };
      } catch (error) {
        if (attempt >= maxRetries || !shouldRetry(error)) throw error;
        const delay = 1_000 * 2 ** attempt + Math.floor(Math.random() * 1_000);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    throw new Error('CPA translation retries exhausted');
  }
}
