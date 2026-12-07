import {
  NOCTURNE_TRANSLATION_MODEL,
  OPENCODE_GO_MUSE_MODEL,
  type TranslationRuntimeProviderKind,
} from './provider-routing';

export const DEEPSEEK_EPISODE_WORKER = NOCTURNE_TRANSLATION_MODEL;
export const MUSE_EPISODE_WORKER = OPENCODE_GO_MUSE_MODEL;
export const EPISODE_WORKER_MODELS = [DEEPSEEK_EPISODE_WORKER, MUSE_EPISODE_WORKER] as const;

export type EpisodePipeline =
  | 'deepseek-flash-off-v1'
  | 'muse-spark-medium-v1'
  | 'opencode-go-deepseek-v2'
  | 'opencode-go-muse-v2';

export function episodePipelineFor(
  provider: TranslationRuntimeProviderKind,
  modelName: string
): EpisodePipeline | undefined {
  if (provider !== 'opencode-go') return undefined;
  if (modelName === DEEPSEEK_EPISODE_WORKER) return 'opencode-go-deepseek-v2';
  if (modelName === MUSE_EPISODE_WORKER) return 'opencode-go-muse-v2';
  return undefined;
}

export function isEpisodeWorkerModel(modelName: string, provider: TranslationRuntimeProviderKind) {
  return provider !== 'opencode-go' || episodePipelineFor(provider, modelName) !== undefined;
}

export function episodePipelinePromptVersion(pipeline: EpisodePipeline | undefined) {
  if (!pipeline) return undefined;
  return pipeline === 'deepseek-flash-off-v1' || pipeline === 'muse-spark-medium-v1' ? 'v4' : 'v5';
}
