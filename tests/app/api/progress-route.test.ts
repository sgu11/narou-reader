import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  updateReadingProgress: vi.fn(),
  ProgressProfileMismatchError: class extends Error {},
  EpisodeNotFoundError: class extends Error {
    constructor() {
      super('Episode not found');
      this.name = 'EpisodeNotFoundError';
    }
  },
}));

vi.mock('@/modules/library/application/update-progress', () => ({
  updateReadingProgress: mocks.updateReadingProgress,
  EpisodeNotFoundError: mocks.EpisodeNotFoundError,
  ProgressProfileMismatchError: mocks.ProgressProfileMismatchError,
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { PUT } from '@/app/api/progress/route';

const validBody = {
  episodeId: '11111111-1111-4111-8111-111111111111',
  language: 'ko',
  progressPercent: 42,
};

describe('PUT /api/progress status-code contract', () => {
  beforeEach(() => {
    mocks.updateReadingProgress.mockReset();
  });

  it('accepts valid input', async () => {
    mocks.updateReadingProgress.mockResolvedValue(undefined);
    const response = await PUT(
      new Request('http://localhost/api/progress', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validBody),
      })
    );

    expect(response.status).toBe(200);
  });

  it('returns 400 for a malformed payload', async () => {
    const response = await PUT(
      new Request('http://localhost/api/progress', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ episodeId: 'not-a-uuid', language: 'xx' }),
      })
    );

    expect(response.status).toBe(400);
    expect(mocks.updateReadingProgress).not.toHaveBeenCalled();
  });

  it('returns 400 for malformed JSON instead of treating it as a server fault', async () => {
    const response = await PUT(
      new Request('http://localhost/api/progress', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: '{',
      })
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Invalid JSON' });
    expect(mocks.updateReadingProgress).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown episode (client error)', async () => {
    mocks.updateReadingProgress.mockRejectedValue(new mocks.EpisodeNotFoundError());
    const response = await PUT(
      new Request('http://localhost/api/progress', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validBody),
      })
    );

    expect(response.status).toBe(404);
  });

  it('returns 500 for a server-side failure so offline replays are preserved', async () => {
    mocks.updateReadingProgress.mockRejectedValue(new Error('connection refused'));
    const response = await PUT(
      new Request('http://localhost/api/progress', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validBody),
      })
    );

    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe('Failed to update progress');
  });
});
