import { describe, expect, it } from 'vitest';
import {
  ActiveTranslationSessionError,
  buildSessionPromptSnapshot,
  buildSessionRecoveryDeferral,
  ownsLiveTranslationSessionLease,
  resolveSessionGlossarySnapshot,
  resolveSessionSummaryRuntime,
  selectSessionRecoveryAction,
  shouldAbortSessionTranslationBeforeProvider,
  splitSessionGlossaryRefreshBatches,
} from '@/modules/translation/application/translation-session-safety';
import {
  getTranslationLeaseRetryDelayFromState,
  isExpiredTranslationProcessingLease,
  ownsLiveTranslationProcessingLease,
} from '@/modules/translation/application/request-translation';

describe('session summary route freeze', () => {
  it('uses the separately frozen summary route instead of mutable settings', () => {
    const runtime = resolveSessionSummaryRuntime({
      providerKind: 'openrouter',
      modelName: 'deepseek/deepseek-v4-flash',
      runtimeProfileSnapshot: {
        reasoning: 'off',
        maxTokens: 4096,
        openRouterProviderHint: { only: ['DeepSeek'] },
        sessionSummary: {
          providerKind: 'cpa',
          modelName: 'gpt-5.6-luna',
          reasoning: 'off',
          maxTokens: 2048,
          openRouterProviderHint: null,
        },
      },
    });

    expect(runtime.providerKind).toBe('cpa');
    expect(runtime.modelName).toBe('gpt-5.6-luna');
    expect(runtime.profile).toEqual({ reasoning: 'off', maxTokens: 2048 });
  });
});

describe('session provider-start fence', () => {
  it('does not start a provider call after a cancellation wins the session race', () => {
    expect(
      shouldAbortSessionTranslationBeforeProvider({
        sessionStatus: 'cancelled',
        leaseOwned: false,
      })
    ).toBe(true);
  });

  it('allows the single current lease holder to start the episode', () => {
    expect(
      shouldAbortSessionTranslationBeforeProvider({
        sessionStatus: 'active',
        leaseOwned: true,
      })
    ).toBe(false);
  });

  it('does not abort an active session solely because another worker owns its lease', () => {
    expect(
      shouldAbortSessionTranslationBeforeProvider({
        sessionStatus: 'active',
        leaseOwned: false,
      })
    ).toBe(false);
  });
});

describe('session lease-loss recovery', () => {
  const now = new Date('2026-07-30T00:00:00.000Z');

  it('defers the current recovery delivery when a renewed session lease is still live', () => {
    const action = selectSessionRecoveryAction({
      status: 'active',
      expectedNextIndex: 4,
      currentIndex: 4,
      totalEpisodes: 10,
      leaseExpiresAt: new Date('2026-07-30T00:02:00.000Z'),
      now,
    });
    expect(action).toEqual({
      kind: 'advance',
      currentIndex: 4,
      leaseRecovery: true,
      delayMs: 120_100,
    });
    const deferred = buildSessionRecoveryDeferral(action, 4);
    expect(deferred?.name).toBe('JobDeferredError');
    expect(deferred?.delayMs).toBe(120_100);
    expect(deferred?.result).toMatchObject({
      stage: 'waiting-for-session-lease',
      currentIndex: 4,
      nextIndex: 4,
    });
  });

  it('schedules the expected successor after another owner has advanced', () => {
    expect(
      selectSessionRecoveryAction({
        status: 'active',
        expectedNextIndex: 5,
        currentIndex: 4,
        totalEpisodes: 10,
        leaseExpiresAt: null,
        now,
      })
    ).toEqual({
      kind: 'advance',
      currentIndex: 5,
      leaseRecovery: false,
      delayMs: 0,
    });
  });

  it('immediately reclaims a same-index active session when its lease is null', () => {
    const action = selectSessionRecoveryAction({
      status: 'active',
      expectedNextIndex: 4,
      currentIndex: 4,
      totalEpisodes: 10,
      leaseExpiresAt: null,
      now,
    });
    expect(action).toEqual({
      kind: 'advance',
      currentIndex: 4,
      leaseRecovery: false,
      delayMs: 0,
    });
    expect(buildSessionRecoveryDeferral(action, 4)).toBeNull();
  });
});

describe('session processing translation reclaim', () => {
  const now = new Date('2026-07-30T00:00:00.000Z');

  it('allows an expired processing row to be reclaimed instead of bounded busy-waiting', () => {
    expect(
      isExpiredTranslationProcessingLease(
        {
          status: 'processing',
          processingLeaseExpiresAt: new Date('2026-07-29T23:59:59.999Z'),
          processingStartedAt: new Date('2026-07-29T23:50:00.000Z'),
        },
        now
      )
    ).toBe(true);
    expect(
      isExpiredTranslationProcessingLease(
        {
          status: 'processing',
          processingLeaseExpiresAt: new Date('2026-07-30T00:01:00.000Z'),
          processingStartedAt: new Date('2026-07-29T23:50:00.000Z'),
        },
        now
      )
    ).toBe(false);
  });

  it('waits until a live translation lease boundary without consuming busy retries', () => {
    expect(
      getTranslationLeaseRetryDelayFromState(
        {
          status: 'processing',
          processingLeaseExpiresAt: new Date('2026-07-30T00:01:00.000Z'),
          processingStartedAt: new Date('2026-07-29T23:55:00.000Z'),
        },
        now
      )
    ).toBe(60_100);
  });
});

describe('domain lease expiry fences', () => {
  const deadline = new Date('2026-07-30T00:10:00.000Z');

  it('rejects a post-provider translation result once the original lease expires', () => {
    const observedLease = {
      status: 'processing',
      processingToken: 'translation-token-1',
      leaseToken: 'translation-token-1',
      processingLeaseExpiresAt: deadline,
    };

    expect(
      ownsLiveTranslationProcessingLease(observedLease, new Date('2026-07-30T00:09:59.999Z'))
    ).toBe(true);
    expect(ownsLiveTranslationProcessingLease(observedLease, deadline)).toBe(false);
    expect(
      ownsLiveTranslationProcessingLease(
        { ...observedLease, processingToken: 'replacement-token' },
        new Date('2026-07-30T00:09:59.999Z')
      )
    ).toBe(false);
  });

  it('rejects an expired session owner before it can renew or advance the cursor', () => {
    const observedLease = {
      status: 'active',
      currentLeaseToken: 'session-token-1',
      leaseToken: 'session-token-1',
      leaseExpiresAt: deadline,
    };

    expect(
      ownsLiveTranslationSessionLease(observedLease, new Date('2026-07-30T00:09:59.999Z'))
    ).toBe(true);
    expect(ownsLiveTranslationSessionLease(observedLease, deadline)).toBe(false);
    expect(
      ownsLiveTranslationSessionLease(
        { ...observedLease, currentLeaseToken: 'replacement-token' },
        new Date('2026-07-30T00:09:59.999Z')
      )
    ).toBe(false);
  });
});

describe('frozen session prompt identity', () => {
  const runtimeProfile = {
    reasoning: 'off' as const,
    maxTokens: 4096,
    openRouterProviderHint: { only: ['DeepSeek'] },
  };

  it('keeps the rendered glossary stable after a restart/cache eviction even if live terms change', () => {
    const frozen = buildSessionPromptSnapshot({
      provider: 'openrouter',
      modelName: 'deepseek/deepseek-v4-flash',
      globalPrompt: '',
      glossaryVersion: 2,
      styleGuide: '## 말투 / 화자\n- 차분한 서술',
      entries: [
        {
          termJa: '黒龍',
          termKo: '흑룡',
          reading: null,
          category: 'character',
          notes: null,
          importance: 5,
        },
      ],
      runtimeProfile,
    });
    const laterLivePrompt = buildSessionPromptSnapshot({
      provider: 'openrouter',
      modelName: 'deepseek/deepseek-v4-flash',
      globalPrompt: '',
      glossaryVersion: 3,
      styleGuide: '새 규칙',
      entries: [],
      runtimeProfile,
    }).glossarySnapshot;

    expect(resolveSessionGlossarySnapshot(frozen.glossarySnapshot, laterLivePrompt)).toBe(
      frozen.glossarySnapshot
    );
    expect(frozen.glossarySnapshot).toContain('차분한 서술');
    expect(frozen.glossarySnapshot).not.toContain('黒龍');
    expect(frozen.glossaryTermsSnapshot).toEqual([
      {
        termJa: '黒龍',
        termKo: '흑룡',
        category: 'character',
        importance: 5,
      },
    ]);
  });

  it('includes frozen runtime policy in the session fingerprint', () => {
    const input = {
      provider: 'openrouter',
      modelName: 'deepseek/deepseek-v4-flash',
      globalPrompt: '',
      glossaryVersion: 1,
      styleGuide: '',
      entries: [],
    };
    const low = buildSessionPromptSnapshot({ ...input, runtimeProfile });
    const high = buildSessionPromptSnapshot({
      ...input,
      runtimeProfile: { ...runtimeProfile, reasoning: 'high' },
    });
    expect(high.promptFingerprint).not.toBe(low.promptFingerprint);
  });

  it('includes the frozen summary route in the session fingerprint', () => {
    const input = {
      provider: 'openrouter',
      modelName: 'deepseek/deepseek-v4-flash',
      globalPrompt: '',
      glossaryVersion: 1,
      styleGuide: '',
      entries: [],
    };
    const first = buildSessionPromptSnapshot({
      ...input,
      runtimeProfile: {
        ...runtimeProfile,
        sessionSummary: {
          modelName: 'gpt-5.6-luna',
          providerKind: 'cpa' as const,
          reasoning: 'off' as const,
          maxTokens: 2048,
          openRouterProviderHint: null,
        },
      },
    });
    const second = buildSessionPromptSnapshot({
      ...input,
      runtimeProfile: {
        ...runtimeProfile,
        sessionSummary: {
          modelName: 'gpt-5.4',
          providerKind: 'cpa' as const,
          reasoning: 'off' as const,
          maxTokens: 2048,
          openRouterProviderHint: null,
        },
      },
    });
    expect(second.promptFingerprint).not.toBe(first.promptFingerprint);
  });

  it('splits a 100-episode session catch-up into five exact batches without omissions', () => {
    const episodeIds = Array.from({ length: 100 }, (_, index) => `episode-${index + 1}`);
    const batches = splitSessionGlossaryRefreshBatches(episodeIds);
    expect(batches).toHaveLength(5);
    expect(batches.every((batch) => batch.length === 20)).toBe(true);
    expect(batches.flat()).toEqual(episodeIds);
  });

  it('exposes an actionable active-session conflict', () => {
    const error = new ActiveTranslationSessionError('novel-1', 'session-1');
    expect(error.name).toBe('ActiveTranslationSessionError');
    expect(error.sessionId).toBe('session-1');
  });
});
