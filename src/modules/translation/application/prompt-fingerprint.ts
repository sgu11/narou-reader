import { EPISODE_CHUNK_POLICY_VERSION } from './chunk-episode';
import { RESIDUE_POLICY } from '../domain/script-residue';
import { BENCHMARK_PROMPT_CONTRACT } from '../domain/default-prompt';
import { TRANSLATION_CHUNK_POLICY_VERSION } from '../domain/translation-text-boundary';
import { TRANSLATION_CONTEXT_CONTRACT_VERSION } from './translation-context-pack';
import { createHash } from 'crypto';
import type { FrozenTranslationRuntimeProfile } from '../domain/provider';
import type { ConfirmedTranslationTerm } from '../domain/glossary-entry';

export type FingerprintGlossaryTerm = Pick<
  ConfirmedTranslationTerm,
  'termJa' | 'termKo' | 'category' | 'importance'
> & {
  id?: string;
  placeBaseId?: string | null;
  reading?: string | null;
  notes?: string | null;
};

function digestConfirmedTerms(terms: FingerprintGlossaryTerm[]): string {
  const canonical = terms
    .map((term) =>
      JSON.stringify([
        term.termJa,
        term.termKo,
        term.reading ?? '',
        term.category,
        term.notes ?? '',
        term.importance,
        ...(term.id ? [term.id, term.placeBaseId ?? ''] : []),
      ])
    )
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function computePromptFingerprint(inputs: {
  provider: string;
  modelName: string;
  promptVersion: string;
  globalPrompt: string;
  styleGuide: string;
  glossaryVersion: number;
  sessionMode: boolean;
  runtimeProfile?: FrozenTranslationRuntimeProfile;
  confirmedTerms?: FingerprintGlossaryTerm[];
}): string {
  const runtimeProfile = inputs.runtimeProfile;
  const payloadParts = [
    BENCHMARK_PROMPT_CONTRACT.providerBasePromptVersion,
    BENCHMARK_PROMPT_CONTRACT.sourceLayoutInstructionVersion,
    BENCHMARK_PROMPT_CONTRACT.chunkContinuityInstructionVersion,
    TRANSLATION_CONTEXT_CONTRACT_VERSION,
    TRANSLATION_CHUNK_POLICY_VERSION,
    EPISODE_CHUNK_POLICY_VERSION,
    RESIDUE_POLICY,
    inputs.provider,
    inputs.modelName,
    inputs.promptVersion,
    inputs.globalPrompt,
    inputs.styleGuide,
    String(inputs.glossaryVersion),
    inputs.sessionMode ? 'session' : 'standalone',
    runtimeProfile?.reasoning ?? 'runtime-profile-unfrozen',
    runtimeProfile ? String(runtimeProfile.maxTokens) : '',
    runtimeProfile?.openRouterProviderHint?.only.join(',') ?? 'no-provider-pin',
  ];
  if (runtimeProfile?.episodePipeline)
    payloadParts.push('episode-pipeline', runtimeProfile.episodePipeline);
  if (runtimeProfile?.sessionSummary) {
    payloadParts.push(
      runtimeProfile.sessionSummary.providerKind,
      runtimeProfile.sessionSummary.modelName,
      runtimeProfile.sessionSummary.reasoning,
      String(runtimeProfile.sessionSummary.maxTokens),
      runtimeProfile.sessionSummary.openRouterProviderHint?.only.join(',') ?? 'no-provider-pin'
    );
  }
  if (runtimeProfile?.reviewer) {
    const reviewer = runtimeProfile.reviewer;
    payloadParts.push(
      'reviewer',
      reviewer.providerKind,
      reviewer.modelName,
      reviewer.reasoning,
      String(reviewer.maxTokens),
      reviewer.openRouterProviderHint?.only.join(',') ?? 'no-provider-pin'
    );
  }
  if (inputs.confirmedTerms !== undefined) {
    payloadParts.push('confirmed-terms', digestConfirmedTerms(inputs.confirmedTerms));
  }
  const payload = payloadParts.join('\0');

  return createHash('sha256').update(payload).digest('hex').slice(0, 16);
}
