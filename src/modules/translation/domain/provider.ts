import type { EpisodePipeline } from './episode-pipeline';
import type { TranslationRuntimeProviderKind } from './provider-routing';

export interface TranslationRequest {
  sourceText: string;
  sourceLanguage: 'ja';
  targetLanguage: 'ko';
  previousChunkTranslation?: string;
  /** Previous Japanese chunk tail for context only. Its content stays outside the translation. */
  previousChunkSourceTail?: string;
  chunkLabel?: string;
  isAuthorNote?: boolean;
  /** The source contains section markers that the output must reproduce verbatim. */
  sectionMarkers?: boolean;
  /** Treats sourceText as an existing Korean draft and returns the whole revised draft. */
  repairInstructions?: string;
  repairMode?: 'contextual-review';
  singleAttempt?: boolean;
  retryDiagnostics?: string;
  temperatureOverride?: number;
  activeReference?: string;
  /**
   * Defaults to indexed non-blank lines with deterministic blank-line restoration outside
   * repair mode.
   */
  indexedLines?: boolean;
}

/** A null openRouterProviderHint freezes an unpinned route even if environment defaults change. */
export interface FrozenTranslationRuntimeProfile {
  reasoning: 'off' | 'low' | 'high' | 'xhigh';
  maxTokens: number;
  episodePipeline?: EpisodePipeline;
  openRouterProviderHint: { only: string[] } | null;
  sessionSummary?: FrozenSessionSummaryRuntime;
  reviewer?: FrozenSessionSummaryRuntime;
}

export interface FrozenSessionSummaryRuntime {
  modelName: string;
  providerKind: TranslationRuntimeProviderKind;
  reasoning: 'off' | 'low' | 'high' | 'xhigh';
  maxTokens: number;
  openRouterProviderHint: { only: string[] } | null;
}

export interface TranslationResult {
  translatedText: string;
  provider: string;
  modelName: string;
  returnedModelName?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheHitTokens?: number | null;
  cacheWriteTokens?: number | null;
  cacheMissTokens?: number | null;
  reasoningTokens?: number | null;
  finishReason?: string;
  truncationRecovered?: boolean;
  /** Missing 1-based non-blank IDs from a partial indexed decode. Raw fallback has no IDs. */
  missingIndexedLineIds?: number[];
}

export interface TranslationProvider {
  readonly provider: string;
  readonly modelName: string;
  translate(request: TranslationRequest, contextSummary?: string): Promise<TranslationResult>;
}
