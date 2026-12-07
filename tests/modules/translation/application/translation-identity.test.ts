import { describe, expect, it } from 'vitest';
import {
  buildTranslationIdentity,
  canClaimTranslationForProcessing,
  isStaleActiveTranslation,
} from '@/modules/translation/application/request-translation';

describe('buildTranslationIdentity', () => {
  it('includes promptFingerprint in the reusable translation identity', () => {
    expect(
      buildTranslationIdentity({
        episodeId: 'episode-1',
        targetLanguage: 'ko',
        provider: 'deepseek-native',
        modelName: 'deepseek/deepseek-v4-flash',
        promptVersion: 'v3',
        sourceChecksum: 'checksum-1',
        promptFingerprint: 'fingerprint-a',
      })
    ).toEqual({
      episodeId: 'episode-1',
      targetLanguage: 'ko',
      provider: 'deepseek-native',
      modelName: 'deepseek/deepseek-v4-flash',
      promptVersion: 'v3',
      sourceChecksum: 'checksum-1',
      promptFingerprint: 'fingerprint-a',
    });
  });
});

describe('isStaleActiveTranslation', () => {
  const cutoff = new Date('2026-07-03T00:05:00.000Z');
  const oldDate = new Date('2026-07-03T00:00:00.000Z');
  const freshDate = new Date('2026-07-03T00:10:00.000Z');

  it('treats old processing rows as stale', () => {
    expect(
      isStaleActiveTranslation(
        {
          status: 'processing',
          processingStartedAt: oldDate,
          updatedAt: freshDate,
        },
        cutoff
      )
    ).toBe(true);
  });

  it('treats old queued rows as stale by updatedAt', () => {
    expect(
      isStaleActiveTranslation(
        {
          status: 'queued',
          processingStartedAt: null,
          updatedAt: oldDate,
        },
        cutoff
      )
    ).toBe(true);
  });

  it('keeps fresh active rows in place', () => {
    expect(
      isStaleActiveTranslation(
        {
          status: 'queued',
          processingStartedAt: null,
          updatedAt: freshDate,
        },
        cutoff
      )
    ).toBe(false);
  });
});

describe('translation retry fencing', () => {
  it("allows the job's next attempt to reclaim a provider or stale-recovery failure", () => {
    expect(canClaimTranslationForProcessing('failed', 'TRANSLATION_ERROR')).toBe(true);
    expect(canClaimTranslationForProcessing('failed', 'STALE_RECOVERY')).toBe(true);
  });

  it('never lets a cancelled row re-enter the provider path', () => {
    expect(canClaimTranslationForProcessing('failed', 'CANCELLED')).toBe(false);
    expect(canClaimTranslationForProcessing('failed', 'SESSION_ABORTED')).toBe(false);
    expect(canClaimTranslationForProcessing('available', null)).toBe(false);
  });
});
