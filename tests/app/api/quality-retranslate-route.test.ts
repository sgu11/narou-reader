import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/novels/[novelId]/quality/retranslate/route';
import {
  ActiveTranslationSessionError,
  NoUntranslatedEpisodesError,
} from '@/modules/translation/application/translation-sessions';

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  create: vi.fn(),
  activeSession: class extends Error {},
  emptyScope: class extends Error {},
}));
vi.mock('@/lib/db/client', () => ({
  getDb: () => ({ select: () => ({ from: () => ({ where: mocks.find }) }) }),
}));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => null }));
vi.mock('@/modules/translation/application/translation-sessions', () => ({
  createTranslationSession: mocks.create,
  ActiveTranslationSessionError: mocks.activeSession,
  NoUntranslatedEpisodesError: mocks.emptyScope,
}));

const novelId = randomUUID();
const post = (code?: string) =>
  POST(
    new NextRequest(
      `http://localhost/api/novels/${novelId}/quality/retranslate${code === undefined ? '' : '?code=' + encodeURIComponent(code)}`,
      { method: 'POST' }
    ),
    { params: Promise.resolve({ novelId }) }
  );

beforeEach(() => {
  vi.resetAllMocks();
  mocks.find.mockResolvedValue([{ id: novelId }]);
});

it('queues only a well-formed, explicit warning type', async () => {
  expect((await post()).status).toBe(400);
  expect((await post('GLOSSARY_MISMATCH,LINE_OMISSION')).status).toBe(400);
  expect(mocks.create).not.toHaveBeenCalled();
  mocks.create.mockResolvedValue({ sessionId: 'session', total: 2 });
  const response = await post('GLOSSARY_MISMATCH');
  expect(response.status).toBe(202);
  await expect(response.json()).resolves.toEqual({ sessionId: 'session', queued: 2 });
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(novelId, {
    qualityWarningCode: 'GLOSSARY_MISMATCH',
  });
});

it('maps an active session and an empty selection to actionable receipts', async () => {
  mocks.create.mockRejectedValueOnce(new ActiveTranslationSessionError(novelId, 'active'));
  const blocked = await post('LINE_OMISSION');
  expect(blocked.status).toBe(409);
  await expect(blocked.json()).resolves.toEqual({ code: 'active_session' });
  mocks.create.mockRejectedValueOnce(new NoUntranslatedEpisodesError());
  await expect((await post('LINE_OMISSION')).json()).resolves.toEqual({ queued: 0 });
});
