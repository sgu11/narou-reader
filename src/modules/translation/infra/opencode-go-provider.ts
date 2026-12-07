import { randomUUID } from 'node:crypto';
import { resolveWorkloadProfile } from '@/lib/env';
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
import {
  buildTranslationSystemPrompt,
  resolveTranslationPromptMode,
} from '../domain/translation-system-prompt';
import { resolveEpisodeOutputTokenBudget } from './episode-output-budget';
import { NOCTURNE_TRANSLATION_MODEL } from '../domain/provider-routing';
import { callOpenCodeGoCompletion } from './opencode-go-client';

const RETRYABLE_HTTP_STATUS = new Set(['429', '502', '503', '504']);

function shouldRetryOpenCodeGo(error: unknown): boolean {
  if (!(error instanceof Error)) return true;
  const httpStatus = error.message.match(/OpenCode Go completion HTTP (\d{3})/)?.[1];
  if (httpStatus) return RETRYABLE_HTTP_STATUS.has(httpStatus);
  if (
    error.message.startsWith('Unknown OpenCode Go model:') ||
    error.message.startsWith('OpenCode Go model must use') ||
    error.message.startsWith('Unsupported OpenCode Go translation model:')
  ) {
    return false;
  }
  return true;
}

export class OpenCodeGoProvider implements TranslationProvider {
  readonly provider = 'opencode-go';

  constructor(
    private readonly apiKey: string,
    readonly modelName: string,
    private readonly globalPrompt = '',
    private readonly glossary = '',
    private readonly sessionId: string = randomUUID(),
    private readonly runtimeProfile?: FrozenTranslationRuntimeProfile
  ) {}

  async translate(
    request: TranslationRequest,
    contextSummary?: string
  ): Promise<TranslationResult> {
    const profile = this.runtimeProfile ?? resolveWorkloadProfile('translate');
    const mode = resolveTranslationPromptMode(request);
    const messages = buildEpisodeTranslationMessages(
      buildTranslationSystemPrompt(this.globalPrompt, this.glossary, { mode }),
      request,
      contextSummary
    );
    const pipeline = this.runtimeProfile?.episodePipeline;
    const reasoning =
      pipeline === 'muse-spark-medium-v1' ||
      (pipeline === 'opencode-go-muse-v2' && profile.reasoning === 'off')
        ? 'medium'
        : profile.reasoning;
    const temperature =
      this.modelName === NOCTURNE_TRANSLATION_MODEL && reasoning === 'off'
        ? (request.temperatureOverride ?? (mode === 'translate' ? 0.65 : 0.3))
        : resolveTranslationTemperature(this.modelName, profile.reasoning, request);
    let maxTokens = resolveEpisodeOutputTokenBudget(request.sourceText.length, profile.maxTokens);
    const maxRetries = request.singleAttempt ? 0 : 3;
    const MAX_TRUNCATION_RETRIES = 2;
    let truncationRetries = 0;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const completion = await callOpenCodeGoCompletion({
          apiKey: this.apiKey,
          modelName: this.modelName,
          messages,
          maxTokens,
          sessionId: this.sessionId,
          operation: 'translation.episode',
          temperature,
          reasoning,
          timeoutMs: 180_000,
        });

        const ceiling = completion.maxOutputTokens ?? 131_072;
        if (
          completion.finishReason === 'length' &&
          truncationRetries < MAX_TRUNCATION_RETRIES &&
          maxTokens < ceiling &&
          attempt < maxRetries
        ) {
          const nextMaxTokens = Math.min(maxTokens * 2, ceiling);
          logger.warn('OpenCode Go finish_reason=length — retrying with a larger output budget', {
            model: this.modelName,
            previousMaxTokens: maxTokens,
            nextMaxTokens,
            chunkLabel: request.chunkLabel,
          });
          maxTokens = nextMaxTokens;
          truncationRetries += 1;
          continue;
        }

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
          ...extractUsageTelemetry(completion.usage),
          finishReason: completion.finishReason,
        };
      } catch (error) {
        if (attempt >= maxRetries || !shouldRetryOpenCodeGo(error)) throw error;
        const is429 = error instanceof Error && error.message.includes('HTTP 429');
        const base = is429 ? 5_000 : 1_000;
        const delay = base * 2 ** attempt + Math.floor(Math.random() * 1_000);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }

    throw new Error('OpenCode Go translation retries exhausted');
  }
}
