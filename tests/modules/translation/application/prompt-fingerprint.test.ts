import { describe, it, expect } from 'vitest';
import { computePromptFingerprint } from '@/modules/translation/application/prompt-fingerprint';

const baseInput = {
  provider: 'openrouter',
  modelName: 'deepseek/deepseek-v4-flash',
  promptVersion: 'v3',
  globalPrompt: 'Be accurate',
  styleGuide: 'Use casual tone',
  glossaryVersion: 3,
  sessionMode: true,
};

describe('computePromptFingerprint', () => {
  it('fingerprints the new base prompt and emphasis reference contract even with a custom prompt', () => {
    expect(computePromptFingerprint(baseInput)).toBe('88b70c221e7ca343');
  });

  it('returns the same hash for identical input', () => {
    const a = computePromptFingerprint(baseInput);
    const b = computePromptFingerprint(baseInput);
    expect(a).toBe(b);
  });

  it('changes hash when globalPrompt changes', () => {
    const a = computePromptFingerprint(baseInput);
    const b = computePromptFingerprint({
      ...baseInput,
      globalPrompt: 'Be creative',
    });
    expect(a).not.toBe(b);
  });

  it('changes hash when modelName changes', () => {
    const a = computePromptFingerprint(baseInput);
    const b = computePromptFingerprint({
      ...baseInput,
      modelName: 'anthropic/claude-sonnet-4',
    });
    expect(a).not.toBe(b);
  });

  it('changes hash when promptVersion changes', () => {
    const a = computePromptFingerprint(baseInput);
    const b = computePromptFingerprint({ ...baseInput, promptVersion: 'v4' });
    expect(a).not.toBe(b);
  });

  it('changes hash when styleGuide changes', () => {
    const a = computePromptFingerprint(baseInput);
    const b = computePromptFingerprint({
      ...baseInput,
      styleGuide: 'Use formal honorifics',
    });
    expect(a).not.toBe(b);
  });

  it('changes hash when glossaryVersion changes', () => {
    const a = computePromptFingerprint(baseInput);
    const b = computePromptFingerprint({
      ...baseInput,
      glossaryVersion: 5,
    });
    expect(a).not.toBe(b);
  });

  it('changes hash when sessionMode changes', () => {
    const a = computePromptFingerprint({ ...baseInput, sessionMode: true });
    const b = computePromptFingerprint({ ...baseInput, sessionMode: false });
    expect(a).not.toBe(b);
  });

  it('changes hash when the frozen paid-call policy changes', () => {
    const a = computePromptFingerprint({
      ...baseInput,
      runtimeProfile: {
        reasoning: 'off',
        maxTokens: 4096,
        openRouterProviderHint: { only: ['DeepSeek'] },
      },
    });
    const b = computePromptFingerprint({
      ...baseInput,
      runtimeProfile: {
        reasoning: 'high',
        maxTokens: 8192,
        openRouterProviderHint: { only: ['DeepSeek'] },
      },
    });
    expect(a).not.toBe(b);
  });

  it('includes a sorted digest of frozen confirmedTerms independently of array order', () => {
    const termsA = [
      { termJa: '王都', termKo: '왕도', category: 'place', importance: 4 },
      { termJa: 'リナ', termKo: '리나', category: 'character', importance: 5 },
    ];
    const termsB = [...termsA].reverse();
    const termsChanged = [
      { termJa: '王都', termKo: '수도', category: 'place', importance: 4 },
      { termJa: 'リナ', termKo: '리나', category: 'character', importance: 5 },
    ];

    expect(computePromptFingerprint({ ...baseInput, confirmedTerms: termsA })).toBe(
      computePromptFingerprint({ ...baseInput, confirmedTerms: termsB })
    );
    expect(computePromptFingerprint({ ...baseInput, confirmedTerms: termsA })).not.toBe(
      computePromptFingerprint({ ...baseInput, confirmedTerms: termsChanged })
    );
  });
});
