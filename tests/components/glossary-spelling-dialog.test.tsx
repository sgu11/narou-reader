// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GlossarySpellingDialog } from '@/components/glossary-spelling-dialog';
import type { GlossaryEntry } from '@/components/glossary-editor-types';

afterEach(() => vi.unstubAllGlobals());

it('offers unique alternatives, excludes the current spelling, and uses a clicked spelling in the preview', async () => {
  const entry: GlossaryEntry = {
    id: 'entry-1',
    novelId: 'novel-1',
    status: 'confirmed',
    termJa: 'アリス',
    termKo: '앨리스',
    category: 'character',
    reading: null,
    notes: null,
    importance: 3,
    sourceEpisodeNumber: null,
    confidence: null,
    createdAt: '',
    updatedAt: '',
    suggestionHistory: [' 앨리스 ', '아리스', ' 아리스 ', '알리스', ''].map((termKo) => ({
      termKo,
      reading: null,
      notes: null,
      sourceEpisodeNumber: null,
      provenanceTranslationId: null,
      confidence: null,
    })),
  };
  const fetchMock = vi.fn(async () => Response.json({ error: 'Preview failed' }, { status: 500 }));
  vi.stubGlobal('fetch', fetchMock);
  render(
    <GlossarySpellingDialog novelId="novel-1" entry={entry} onClose={vi.fn()} onApply={vi.fn()} />
  );

  expect(screen.queryByRole('button', { name: '앨리스' })).not.toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: '아리스' })).toHaveLength(1);
  const previous = screen.getByRole('textbox', { name: '이전 표기' });
  const preview = screen.getByRole('button', { name: '미리보기' });
  expect(preview).toBeDisabled();

  const first = screen.getByRole('button', { name: '아리스' });
  fireEvent.click(first);
  expect(previous).toHaveValue('아리스');
  expect(first).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(preview);

  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/novels/novel-1/glossary/entries/entry-1/spelling',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"previous":"아리스"'),
      })
    )
  );
  expect(await screen.findByRole('alert')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '알리스' }));
  expect(previous).toHaveValue('알리스');
  expect(first).toHaveAttribute('aria-pressed', 'false');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

const fullNameEntry: GlossaryEntry = {
  id: 'kirk',
  novelId: 'novel-1',
  status: 'confirmed',
  termJa: 'カーク＝ライト',
  termKo: '커크=라이트',
  category: 'character',
  reading: null,
  notes: null,
  importance: 3,
  sourceEpisodeNumber: null,
  confidence: null,
  createdAt: '',
  updatedAt: '',
};

it('previews and applies the selected short-name scope, then invalidates it when switching back', async () => {
  const path = '/api/novels/novel-1/glossary/entries/kirk/spelling';
  const preview = {
    current: '커크',
    digest: 'short-preview',
    applicable: 16,
    episodes: 16,
    reviewable: 0,
    needsReview: 0,
    related: [],
    changes: [],
    review: [],
    pages: { changes: 0, review: 0 },
    totalPages: { changes: 1, review: 0 },
  };
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ shortName: { termJa: 'カーク', termKo: '커크' } }))
    .mockResolvedValueOnce(Response.json(preview))
    .mockResolvedValueOnce(Response.json({ applied: 16 }))
    .mockResolvedValueOnce(Response.json({ ...preview, applicable: 0, episodes: 0 }));
  vi.stubGlobal('fetch', request);
  const onApply = vi.fn();
  render(
    <GlossarySpellingDialog
      novelId="novel-1"
      entry={fullNameEntry}
      onClose={vi.fn()}
      onApply={onApply}
    />
  );
  fireEvent.click(await screen.findByRole('button', { name: '단축명 (カーク → 커크)' }));
  expect(request.mock.calls[0][0]).toBe(path + '?scope=short-name');
  const previous = screen.getByRole('textbox', { name: '이전 표기' });
  fireEvent.change(previous, { target: { value: '카크' } });
  fireEvent.click(screen.getByRole('button', { name: '미리보기' }));
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({
    previous: '카크',
    scope: 'short-name',
  });
  const apply = await screen.findByRole('button', { name: /적용/u });
  fireEvent.click(apply);
  await waitFor(() => expect(onApply).toHaveBeenCalledExactlyOnceWith(16));
  expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({
    previous: '카크',
    scope: 'short-name',
    digest: 'short-preview',
  });
  const full = screen.getByRole('button', { name: '전체 이름' });
  await waitFor(() => expect(full).toBeEnabled());
  fireEvent.click(full);
  expect(full).toHaveAttribute('aria-pressed', 'true');
  expect(previous).toHaveValue('');
  expect(screen.getByText(/커크 라이트/u)).toBeVisible();
});

it('hides short-name scope when the confirmed glossary has no unambiguous short form', async () => {
  const request = vi.fn().mockResolvedValue(Response.json({ shortName: null }));
  vi.stubGlobal('fetch', request);
  render(
    <GlossarySpellingDialog
      novelId="novel-1"
      entry={fullNameEntry}
      onClose={vi.fn()}
      onApply={vi.fn()}
    />
  );
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect(screen.queryByRole('group', { name: '표기 교정 범위' })).toBeNull();
});
