import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@/lib/db/client', () => ({
  getDb: () => ({ transaction: mocks.transaction }),
}));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => null }));
vi.mock('@/modules/translation/application/glossary-session-guard', () => ({
  lockGlossaryMutation: vi.fn(),
  GlossarySessionActiveError: class extends Error {},
}));

import { POST } from '@/app/api/novels/[novelId]/glossary/entries/route';
import { PUT } from '@/app/api/novels/[novelId]/glossary/entries/[entryId]/route';

const novelId = '00000000-0000-4000-8000-000000000001';
const entryId = '00000000-0000-4000-8000-000000000002';
const url = `http://localhost/api/novels/${novelId}/glossary/entries`;
const entry = { category: 'character', status: 'suggested', termJa: 'アリス', termKo: '앨리스' };
const create = (body: object) =>
  POST(new NextRequest(url, { method: 'POST', body: JSON.stringify(body) }), {
    params: Promise.resolve({ novelId }),
  });
const update = (body: object) =>
  PUT(new NextRequest(`${url}/${entryId}`, { method: 'PUT', body: JSON.stringify(body) }), {
    params: Promise.resolve({ novelId, entryId }),
  });

describe('manual glossary entry routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation(async (callback) =>
      callback({
        insert: () => ({ values: mocks.insert }),
        select: mocks.select,
        update: () => ({ set: mocks.update }),
      })
    );
    mocks.select.mockReturnValue({
      from: () => ({ where: () => ({ limit: async () => [entry] }) }),
    });
    mocks.insert.mockImplementation((values) => ({
      onConflictDoNothing: () => ({ returning: async () => [{ ...values, id: entryId }] }),
    }));
    mocks.update.mockImplementation((values) => ({
      where: () => ({ returning: async () => [{ ...entry, ...values, id: entryId }] }),
    }));
  });

  it.each([
    {
      input: { reading: ' アリス ', notes: ' 존댓말 ' },
      stored: { reading: 'アリス', notes: '존댓말' },
    },
    { input: { reading: '', notes: ' ' }, stored: { reading: null, notes: null } },
  ])('normalizes reading and notes on create and update ($input)', async ({ input, stored }) => {
    const created = await create({ ...entry, ...input });
    const updated = await update(input);

    expect(created.status).toBe(201);
    expect(updated.status).toBe(200);
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining(stored));
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining(stored));
    expect(await created.json()).toMatchObject({ entry: stored });
    expect(await updated.json()).toMatchObject({ entry: stored });
  });

  it('preserves omitted fields while editing a different field', async () => {
    expect((await update({ importance: 4 })).status).toBe(200);

    const [values] = mocks.update.mock.calls[0];
    expect(values).not.toHaveProperty('reading');
    expect(values).not.toHaveProperty('notes');
  });

  it('keeps legacy non-name categories out of manual updates', async () => {
    mocks.select.mockReturnValue({
      from: () => ({ where: () => ({ limit: async () => [{ ...entry, category: 'skill' }] }) }),
    });

    expect((await update({ notes: 'legacy' })).status).toBe(404);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('accepts 80-character notes and rejects longer new notes at both entry points', async () => {
    const notes = '가'.repeat(80);
    expect((await create({ ...entry, notes })).status).toBe(201);
    expect((await update({ notes })).status).toBe(200);
    expect((await create({ ...entry, notes: notes + '가' })).status).toBe(400);
    expect((await update({ notes: notes + '가' })).status).toBe(400);
    expect(mocks.insert).toHaveBeenCalledOnce();
    expect(mocks.update).toHaveBeenCalledOnce();
  });
});
