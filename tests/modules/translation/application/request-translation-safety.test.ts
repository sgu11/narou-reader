import { describe, expect, it, vi } from 'vitest';
import {
  buildDurableGlossaryExtractionJob,
  buildTranslationJobDedupeKey,
  callTranslationProviderWithJobGuard,
  combineCompleteTranslationUsage,
  captureTranslationRuntimeProfile,
  inspectFoldedTranslationResult,
  resolveTranslationSettingsOwnerUserId,
  retainObservedTruncation,
  splitSourceForTruncation,
  translateWithTruncationRecovery,
} from '@/modules/translation/application/request-translation';
import { JobLeaseLostError } from '@/modules/jobs/domain/job-lease-lost-error';
import type { TranslationProvider } from '@/modules/translation/domain/provider';

describe('durable glossary extraction outbox', () => {
  const normalTranslation = {
    novelId: 'novel-1',
    episodeId: 'episode-1',
    episodeNumber: 7,
    translationId: 'translation-1',
  };

  it('uses a stable dedupe identity when post-commit delivery must be retried', () => {
    const persisted = buildDurableGlossaryExtractionJob(normalTranslation);
    const deliveryRetry = buildDurableGlossaryExtractionJob(normalTranslation);

    expect(persisted).toEqual({
      payload: normalTranslation,
      dedupeKey: 'glossary-extract:translation-1',
    });
    expect(deliveryRetry).toEqual(persisted);
  });

  it('does not create per-episode extraction work for a translation session', () => {
    expect(
      buildDurableGlossaryExtractionJob({
        ...normalTranslation,
        sessionId: 'session-1',
      })
    ).toBeNull();
  });
});

describe('translation delivery identity', () => {
  it('creates a distinct durable successor when reclaiming an orphaned domain row', () => {
    expect(buildTranslationJobDedupeKey('translation-1')).toBe('translation:translation-1');
    expect(buildTranslationJobDedupeKey('translation-1', 'reclaim-2')).toBe(
      'translation:translation-1:reclaim-2'
    );
  });
});

describe('translation runtime ownership', () => {
  it('keeps the system visibility sentinel out of UUID settings lookups', () => {
    expect(resolveTranslationSettingsOwnerUserId('site')).toBe(
      '00000000-0000-4000-a000-000000000001'
    );
    expect(resolveTranslationSettingsOwnerUserId('user-1')).toBe('user-1');
  });

  it('does not fingerprint an ignored OpenRouter pin on native DeepSeek', () => {
    expect(
      captureTranslationRuntimeProfile('deepseek/deepseek-v4-flash', 'deepseek-native')
        .openRouterProviderHint
    ).toBeNull();
  });
});

describe('truncation recovery source split', () => {
  it('retains a length audit when folded section markers cannot be parsed', () => {
    expect(
      inspectFoldedTranslationResult(
        { translatedText: '잘린 표식 없는 응답', finishReason: 'length' },
        { hasPreface: true, hasAfterword: true }
      )
    ).toEqual({ parsed: null, hadTruncation: true });
  });

  it('does not erase an earlier length event when a clean retry is adopted', () => {
    expect(retainObservedTruncation(true, 'stop')).toBe(true);
    expect(retainObservedTruncation(false, 'stop')).toBe(false);
  });

  it('retains the exact newline run at the nearest midpoint boundary', () => {
    const source = `${'前'.repeat(120)}\n\n\n${'後'.repeat(110)}`;
    const split = splitSourceForTruncation(source);

    expect(split).toEqual({
      first: '前'.repeat(120),
      second: '後'.repeat(110),
      separator: '\n\n\n',
    });
    expect(`${split!.first}${split!.separator}${split!.second}`).toBe(source);
  });

  it('uses a lossless hard split when the source has no newline', () => {
    const source = '文'.repeat(201);
    const split = splitSourceForTruncation(source);

    expect(split?.separator).toBe('');
    expect(`${split!.first}${split!.second}`).toBe(source);
  });

  it('splits near the midpoint when the only newline is far from it', () => {
    const source = `短\n${'𠮷'.repeat(301)}`;
    const split = splitSourceForTruncation(source)!;
    expect(split.first.length).toBeGreaterThan(290);
    expect(split.first.isWellFormed() && split.second.isWellFormed()).toBe(true);
    expect(`${split.first}${split.separator}${split.second}`).toBe(source);
  });

  it('retains audit evidence when recursive children recover an initial length finish', async () => {
    const provider: TranslationProvider = {
      provider: 'fake',
      modelName: 'fake-model',
      translate: vi
        .fn()
        .mockResolvedValueOnce({
          translatedText: '잘림',
          provider: 'fake',
          modelName: 'fake-model',
          finishReason: 'length',
        })
        .mockResolvedValueOnce({
          translatedText: '앞',
          provider: 'fake',
          modelName: 'fake-model',
          finishReason: 'stop',
        })
        .mockResolvedValueOnce({
          translatedText: '뒤',
          provider: 'fake',
          modelName: 'fake-model',
          finishReason: 'stop',
        }),
    };

    const result = await translateWithTruncationRecovery(
      provider,
      {
        sourceText: `${'前'.repeat(120)}\n\n${'後'.repeat(120)}`,
        sourceLanguage: 'ja',
        targetLanguage: 'ko',
      },
      undefined
    );

    expect(result).toMatchObject({
      translatedText: '앞\n\n뒤',
      finishReason: 'length',
      truncationRecovered: true,
    });
    expect(provider.translate).toHaveBeenCalledTimes(3);
  });
  it('returns a cutoff unchanged for a repair draft with whole-chapter evidence', async () => {
    const provider: TranslationProvider = {
      provider: 'fake',
      modelName: 'fake-model',
      translate: vi.fn().mockResolvedValue({
        translatedText: '잘림',
        provider: 'fake',
        modelName: 'fake-model',
        finishReason: 'length',
      }),
    };
    const result = await translateWithTruncationRecovery(
      provider,
      {
        sourceText: '번역 '.repeat(100),
        sourceLanguage: 'ja',
        targetLanguage: 'ko',
        repairInstructions: 'Only replace the name in line 2.',
      },
      undefined
    );
    expect(provider.translate).toHaveBeenCalledTimes(1);
    expect(result.finishReason).toBe('length');
    expect(result.truncationRecovered).toBeUndefined();
  });

  it('repairs missing indexed lines locally on truncation-split children and remaps unresolved IDs', async () => {
    const firstHalf = `${'前'.repeat(60)}\n${'中'.repeat(60)}`;
    const secondHalf = `${'後'.repeat(60)}\n${'末'.repeat(60)}`;
    const source = `${firstHalf}\n\n${secondHalf}`;

    const translate = vi
      .fn()
      .mockResolvedValueOnce({
        translatedText: '잘림',
        provider: 'fake',
        modelName: 'fake-model',
        finishReason: 'length',
      })
      .mockResolvedValueOnce({
        translatedText: '앞줄\n',
        missingIndexedLineIds: [2],
        provider: 'fake',
        modelName: 'fake-model',
        finishReason: 'stop',
      })
      .mockResolvedValueOnce({
        translatedText: '[2] 가운데줄',
        provider: 'fake',
        modelName: 'fake-model',
        finishReason: 'stop',
      })
      .mockResolvedValueOnce({
        translatedText: '뒷줄\n',
        missingIndexedLineIds: [2],
        provider: 'fake',
        modelName: 'fake-model',
        finishReason: 'stop',
      })
      .mockResolvedValueOnce({
        translatedText: '[2] 끝줄',
        provider: 'fake',
        modelName: 'fake-model',
        finishReason: 'content_filter',
      });

    const provider: TranslationProvider = {
      provider: 'fake',
      modelName: 'fake-model',
      translate,
    };

    const result = await translateWithTruncationRecovery(
      provider,
      {
        sourceText: source,
        sourceLanguage: 'ja',
        targetLanguage: 'ko',
        activeReference: 'TERMS (exact Korean):\n- 前 = 앞',
      },
      undefined
    );

    expect(translate).toHaveBeenCalledTimes(5);
    expect(translate.mock.calls[2]![0]).toMatchObject({
      temperatureOverride: 0.3,
      indexedLines: false,
      activeReference: 'TERMS (exact Korean):\n- 前 = 앞',
    });
    expect(result.translatedText).toBe('앞줄\n가운데줄\n\n뒷줄\n');
    expect(result.missingIndexedLineIds).toEqual([4]);
    expect(result.truncationRecovered).toBe(true);
  });

  it('remaps right-child missing IDs accurately without +1 drift on a mid-line truncation split', async () => {
    const source = `${'長'.repeat(240)}\n最終行`;

    const translate = vi
      .fn()
      .mockResolvedValueOnce({
        translatedText: '잘림',
        provider: 'fake',
        modelName: 'fake-model',
        finishReason: 'length',
      })
      .mockResolvedValueOnce({
        translatedText: '긴 문장 앞부분',
        provider: 'fake',
        modelName: 'fake-model',
        finishReason: 'stop',
      })
      .mockResolvedValueOnce({
        translatedText: '뒷부분\n',
        missingIndexedLineIds: [2],
        provider: 'fake',
        modelName: 'fake-model',
        finishReason: 'stop',
      })
      .mockResolvedValueOnce({
        translatedText: '[2] 마지막 줄',
        provider: 'fake',
        modelName: 'fake-model',
        finishReason: 'content_filter',
      });

    const provider: TranslationProvider = {
      provider: 'fake',
      modelName: 'fake-model',
      translate,
    };

    const result = await translateWithTruncationRecovery(
      provider,
      {
        sourceText: source,
        sourceLanguage: 'ja',
        targetLanguage: 'ko',
      },
      undefined
    );

    expect(result.missingIndexedLineIds).toEqual([2]);
    expect(result.translatedText).toBe('긴 문장 앞부분뒷부분\n');
  });
});

describe('translation provider execution fence', () => {
  const request = {
    sourceText: '本文',
    sourceLanguage: 'ja' as const,
    targetLanguage: 'ko' as const,
  };

  it('does not start a paid call after the parent job lease is lost', async () => {
    const provider: TranslationProvider = {
      provider: 'fake',
      modelName: 'fake-model',
      translate: vi.fn(),
    };
    const guard = {
      assertLease: vi.fn().mockRejectedValue(new JobLeaseLostError('job-1')),
    };

    await expect(
      callTranslationProviderWithJobGuard(provider, request, undefined, guard)
    ).rejects.toBeInstanceOf(JobLeaseLostError);
    expect(provider.translate).not.toHaveBeenCalled();
  });

  it('discards a returned result when the parent lease was lost in flight', async () => {
    const provider: TranslationProvider = {
      provider: 'fake',
      modelName: 'fake-model',
      translate: vi.fn().mockResolvedValue({
        translatedText: '본문',
        provider: 'fake',
        modelName: 'fake-model',
      }),
    };
    const guard = {
      assertLease: vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new JobLeaseLostError('job-1')),
    };

    await expect(
      callTranslationProviderWithJobGuard(provider, request, undefined, guard)
    ).rejects.toBeInstanceOf(JobLeaseLostError);
    expect(provider.translate).toHaveBeenCalledOnce();
    expect(guard.assertLease).toHaveBeenCalledTimes(2);
  });
});

describe('complete translation usage', () => {
  it('includes every billed retry only when each attempt reports the metric', () => {
    expect(
      combineCompleteTranslationUsage([
        {
          translatedText: '잘림',
          provider: 'fake',
          modelName: 'fake-model',
          inputTokens: 100,
          outputTokens: 20,
          cacheHitTokens: 80,
          reasoningTokens: 0,
        },
        {
          translatedText: '완료',
          provider: 'fake',
          modelName: 'fake-model',
          inputTokens: 60,
          outputTokens: 30,
          cacheHitTokens: 40,
        },
      ])
    ).toMatchObject({
      inputTokens: 160,
      outputTokens: 50,
      cacheHitTokens: 120,
    });
    expect(
      combineCompleteTranslationUsage([
        {
          translatedText: '잘림',
          provider: 'fake',
          modelName: 'fake-model',
          cacheHitTokens: 80,
          reasoningTokens: 10,
        },
        {
          translatedText: '완료',
          provider: 'fake',
          modelName: 'fake-model',
          cacheHitTokens: 40,
        },
      ])
    ).not.toHaveProperty('reasoningTokens');
  });
});
