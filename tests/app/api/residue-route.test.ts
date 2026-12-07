import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getResidueEdition: vi.fn(),
  requestTranslation: vi.fn(),
  getTranslationAttempt: vi.fn(),
  ResidueConflict: class ResidueConflict extends Error {},
}));

vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => null }));
vi.mock('@/modules/translation/application/residue-edition', () => ({
  getResidueEdition: mocks.getResidueEdition,
  ResidueConflict: mocks.ResidueConflict,
}));
vi.mock('@/modules/translation/application/request-translation', () => ({
  requestTranslation: mocks.requestTranslation,
}));
vi.mock('@/modules/translation/application/get-translation-attempt', () => ({
  getTranslationAttempt: mocks.getTranslationAttempt,
}));

import { GET, POST } from '@/app/api/translations/episodes/[episodeId]/residue/route';

const EPISODE_ID = randomUUID();
const TRANSLATION_ID = randomUUID();
const NEW_ID = randomUUID();
const SNAPSHOT = 'a'.repeat(64);

describe('episode residue inspection & repair route', () => {
  beforeEach(() => {
    mocks.getResidueEdition.mockReset();
    mocks.requestTranslation.mockReset();
    mocks.getTranslationAttempt.mockReset();
  });

  it('returns 400 for invalid IDs and 404 when no edition exists', async () => {
    const bad = await GET(
      new NextRequest('http://localhost/api/translations/episodes/bad/residue'),
      {
        params: Promise.resolve({ episodeId: 'bad' }),
      }
    );
    expect(bad.status).toBe(400);

    mocks.getResidueEdition.mockResolvedValueOnce(null);
    const missing = await GET(
      new NextRequest(`http://localhost/api/translations/episodes/${EPISODE_ID}/residue`),
      { params: Promise.resolve({ episodeId: EPISODE_ID }) }
    );
    expect(missing.status).toBe(404);
  });

  it('returns inspection findings with line and source context', async () => {
    mocks.getResidueEdition.mockResolvedValueOnce({
      translationId: TRANSLATION_ID,
      reference: { translationId: TRANSLATION_ID, digest: SNAPSHOT, canonical: true },
      report: {
        findings: [
          {
            section: 'body',
            line: 2,
            fragments: ['剣'],
            lineText: '그는 剣을 뽑았다.',
            sourceText: '彼は剣を抜いた。',
          },
        ],
        repairable: true,
        reason: null,
      },
    });
    const res = await GET(
      new NextRequest(
        `http://localhost/api/translations/episodes/${EPISODE_ID}/residue?translationId=${TRANSLATION_ID}`
      ),
      { params: Promise.resolve({ episodeId: EPISODE_ID }) }
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      translationId: TRANSLATION_ID,
      snapshot: SNAPSHOT,
      findings: [
        {
          section: 'body',
          line: 2,
          fragments: ['剣'],
          lineText: '그는 剣을 뽑았다.',
          sourceText: '彼は剣を抜いた。',
        },
      ],
      repairable: true,
      reason: null,
    });
  });

  it('returns 409 on snapshot mismatch or non-repairable edition, 422 on rejected repair, and 202 with reviewer modelName', async () => {
    const post = (body: unknown) =>
      POST(
        new NextRequest(`http://localhost/api/translations/episodes/${EPISODE_ID}/residue`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ episodeId: EPISODE_ID }) }
      );

    mocks.getResidueEdition.mockResolvedValueOnce({
      translationId: TRANSLATION_ID,
      reference: { translationId: TRANSLATION_ID, digest: 'b'.repeat(64), canonical: true },
      report: { findings: [], repairable: true, reason: null },
    });
    expect((await post({ translationId: TRANSLATION_ID, snapshot: SNAPSHOT })).status).toBe(409);

    mocks.getResidueEdition.mockResolvedValueOnce({
      translationId: TRANSLATION_ID,
      reference: { translationId: TRANSLATION_ID, digest: SNAPSHOT, canonical: true },
      report: { findings: [], repairable: false, reason: 'alignment' },
    });
    expect((await post({ translationId: TRANSLATION_ID, snapshot: SNAPSHOT })).status).toBe(409);

    mocks.getResidueEdition.mockResolvedValueOnce({
      translationId: TRANSLATION_ID,
      reference: { translationId: TRANSLATION_ID, digest: SNAPSHOT, canonical: true },
      report: {
        findings: [{ section: 'body', line: 1, fragments: ['剣'] }],
        repairable: true,
        reason: null,
      },
    });
    mocks.requestTranslation.mockResolvedValueOnce({ translationId: NEW_ID, status: 'failed' });
    expect((await post({ translationId: TRANSLATION_ID, snapshot: SNAPSHOT })).status).toBe(422);

    mocks.getResidueEdition.mockResolvedValueOnce({
      translationId: TRANSLATION_ID,
      reference: { translationId: TRANSLATION_ID, digest: SNAPSHOT, canonical: true },
      report: {
        findings: [{ section: 'body', line: 1, fragments: ['剣'] }],
        repairable: true,
        reason: null,
      },
    });
    mocks.requestTranslation.mockResolvedValueOnce({ translationId: NEW_ID, status: 'queued' });
    mocks.getTranslationAttempt.mockResolvedValueOnce({
      id: NEW_ID,
      status: 'queued',
      modelName: 'reviewer-model',
      startedAt: null,
      completedAt: null,
      failure: null,
    });
    const ok = await post({ translationId: TRANSLATION_ID, snapshot: SNAPSHOT });
    expect(ok.status).toBe(202);
    await expect(ok.json()).resolves.toEqual({
      translationId: NEW_ID,
      status: 'queued',
      modelName: 'reviewer-model',
    });
  });
});
