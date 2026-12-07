// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GlossaryEntriesTable } from '@/components/glossary-entries-table';
import type { GlossaryEntry } from '@/components/glossary-editor-types';

function entry(overrides: Partial<GlossaryEntry>): GlossaryEntry {
  return {
    id: 'entry-1',
    novelId: 'novel-1',
    termJa: '勇者',
    termKo: '용사',
    reading: null,
    category: 'character',
    notes: null,
    importance: 3,
    sourceEpisodeNumber: null,
    status: 'confirmed',
    confidence: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('GlossaryEntriesTable', () => {
  it('sorts confirmed names by importance and hides other categories', () => {
    render(
      <GlossaryEntriesTable
        novelId="novel-1"
        entries={[
          entry({ id: 'low', termJa: '低', termKo: '낮음', importance: 1 }),
          entry({ id: 'high', termJa: '高', termKo: '높음', importance: 5 }),
          entry({ id: 'skill', termJa: '雷光', termKo: '뇌광', category: 'skill' }),
          entry({
            id: 'battle',
            termJa: 'ストリゴ防衛戦',
            termKo: '스트리고 방위전',
            category: 'place',
          }),
        ]}
        entriesLoading={false}
        onEntriesChange={() => undefined}
        onReloadEntries={async () => undefined}
        showToast={() => undefined}
      />
    );

    expect(screen.getByRole('button', { name: /^제안/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^장소/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^제외됨/ })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^(전체|용어|스킬|호칭)/ })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^캐릭터/ }));
    const rows = within(screen.getAllByRole('rowgroup')[1]).getAllByRole('row');
    expect(rows[0]).toHaveTextContent('高');
    expect(rows[1]).toHaveTextContent('低');
    expect(screen.queryByText('뇌광')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^장소/ }));
    expect(screen.queryByText('스트리고 방위전')).not.toBeInTheDocument();
  });

  it('preserves both focused inputs across edits and saves the full terms', async () => {
    const onEntriesChange = vi.fn();
    const showToast = vi.fn();
    const updated = entry({
      id: 'entry-1',
      termJa: '魔王',
      termKo: '마왕',
      category: 'term',
      importance: 4,
    });
    const fetchMock = vi.fn(async () => Response.json({ entry: updated }));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <GlossaryEntriesTable
        novelId="novel-1"
        entries={[entry({ id: 'entry-1' })]}
        entriesLoading={false}
        onEntriesChange={onEntriesChange}
        onReloadEntries={async () => undefined}
        showToast={showToast}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /^캐릭터/ }));
    fireEvent.click(screen.getByText('勇者'));
    const table = within(screen.getByRole('table'));
    const termJa = table.getByRole('textbox', { name: '일본어' });
    const termKo = table.getByRole('textbox', { name: '한국어' });

    termJa.focus();
    for (const value of ['魔', '魔王']) {
      fireEvent.change(termJa, { target: { value } });
      expect(table.getAllByRole('textbox')[0]).toBe(termJa);
      expect(termJa).toHaveFocus();
      expect(termJa).toHaveValue(value);
    }
    termKo.focus();
    for (const value of ['마', '마왕']) {
      fireEvent.change(termKo, { target: { value } });
      expect(table.getByRole('textbox', { name: '한국어' })).toBe(termKo);
      expect(termKo).toHaveFocus();
      expect(termKo).toHaveValue(value);
    }

    fireEvent.keyDown(termKo, { key: 'Enter', isComposing: true });
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /저장|Save/ }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/novels/novel-1/glossary/entries/entry-1',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({
            termJa: '魔王',
            termKo: '마왕',
            category: 'character',
            importance: 3,
          }),
        })
      );
    });
    expect(onEntriesChange).toHaveBeenCalledWith([updated]);
    expect(showToast).toHaveBeenCalledWith(expect.any(String), 'success');
  });

  it('shows Suggested tab sorted with conflicts and ready entries first, supports reject and bulk confirm', async () => {
    const onEntriesChange = vi.fn();
    const showToast = vi.fn();
    const conflictEntry = entry({
      id: 'e-conflict',
      termJa: '黒龍',
      termKo: '흑룡',
      status: 'suggested',
      confidence: 0.5,
      suggestionHistory: [
        {
          termKo: '검은 용',
          reading: null,
          notes: null,
          sourceEpisodeNumber: 2,
          provenanceTranslationId: null,
          confidence: 0.5,
        },
      ],
    });
    const readyEntry = entry({
      id: 'e-ready',
      termJa: '王都アルナ',
      termKo: '왕도 아르나',
      category: 'place',
      reading: 'アルナ',
      sourceEvidence: {
        occurrences: [
          {
            episodeId: 'ep-1',
            episodeNumber: 1,
            sourceChecksum: 'a',
            line: 3,
            ja: '王都アルナ',
            ruby: 'アルナ',
          },
        ],
      },
      status: 'suggested',
      confidence: 0.85,
    });
    const lowEntry = entry({
      id: 'e-low',
      termJa: '村',
      termKo: '마을',
      status: 'suggested',
      confidence: 0.4,
    });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          confirmed: 1,
          entries: [{ ...readyEntry, status: 'confirmed', confidence: 1 }],
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          entry: { ...lowEntry, status: 'rejected' },
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    render(
      <GlossaryEntriesTable
        novelId="novel-1"
        entries={[lowEntry, readyEntry, conflictEntry]}
        entriesLoading={false}
        onEntriesChange={onEntriesChange}
        onReloadEntries={async () => undefined}
        showToast={showToast}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /제안|Suggested/ }));
    const rows = within(screen.getAllByRole('rowgroup')[1]).getAllByRole('row');
    expect(rows[0]).toHaveTextContent('黒龍');
    expect(rows[0]).toHaveTextContent('검은 용');
    expect(rows[1]).toHaveTextContent('王都アルナ');
    expect(rows[2]).toHaveTextContent('村');

    fireEvent.click(screen.getByRole('button', { name: /일괄 확정|Confirm ready/ }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/novels/novel-1/glossary/entries/bulk-confirm',
        expect.objectContaining({ method: 'POST' })
      );
    });

    const rejectButtons = screen.getAllByRole('button', { name: /거부|Reject/ });
    fireEvent.click(rejectButtons[2]);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/novels/novel-1/glossary/entries/e-low',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ status: 'rejected' }),
        })
      );
    });
  });

  it('resets pagination when switching equal-length filters', () => {
    const entries = [
      ...Array.from({ length: 31 }, (_, index) =>
        entry({
          id: `character-${index + 1}`,
          termJa: `人${index + 1}`,
          termKo: `사람${index + 1}`,
          category: 'character',
          importance: 31 - index,
        })
      ),
      ...Array.from({ length: 31 }, (_, index) =>
        entry({
          id: `place-${index + 1}`,
          termJa: `用${index + 1}`,
          termKo: `용어${index + 1}`,
          category: 'place',
          importance: 31 - index,
        })
      ),
    ];

    render(
      <GlossaryEntriesTable
        novelId="novel-1"
        entries={entries}
        entriesLoading={false}
        onEntriesChange={() => undefined}
        onReloadEntries={async () => undefined}
        showToast={() => undefined}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /캐릭터/ }));
    fireEvent.click(screen.getByRole('button', { name: '→' }));
    expect(screen.getByText('人31')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /장소/ }));

    expect(screen.getByText('用1')).toBeInTheDocument();
    expect(screen.queryByText('用31')).not.toBeInTheDocument();
  });

  it('resets sticky importance sort when switching to Suggested and preserves conflict/ready priority', () => {
    const entries = [
      entry({
        id: 'low-conf-high-imp',
        termJa: '重要低信頼',
        termKo: '중요낮은신뢰',
        status: 'suggested',
        confidence: 0.4,
        importance: 5,
      }),
      entry({
        id: 'ready-mid-imp',
        termJa: '準備完了',
        termKo: '준비완료',
        reading: 'じゅんび',
        sourceEvidence: {
          occurrences: [
            {
              episodeId: 'ep-1',
              episodeNumber: 1,
              sourceChecksum: 'a',
              line: 3,
              ja: '準備完了',
              ruby: 'じゅんび',
            },
          ],
        },
        status: 'suggested',
        confidence: 0.9,
        importance: 2,
      }),
      entry({
        id: 'conflict-low-imp',
        termJa: '競合用語',
        termKo: '경합용어',
        status: 'suggested',
        confidence: 0.5,
        importance: 1,
        suggestionHistory: [
          {
            termKo: '다른번역',
            reading: null,
            notes: null,
            sourceEpisodeNumber: 2,
            provenanceTranslationId: null,
            confidence: 0.5,
          },
        ],
      }),
    ];

    render(
      <GlossaryEntriesTable
        novelId="novel-1"
        entries={entries}
        entriesLoading={false}
        onEntriesChange={() => undefined}
        onReloadEntries={async () => undefined}
        showToast={() => undefined}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /^캐릭터/ }));
    expect(screen.queryByText('重要低信頼')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /제안|Suggested/ }));
    const suggestedRows = within(screen.getAllByRole('rowgroup')[1]).getAllByRole('row');
    expect(suggestedRows[0]).toHaveTextContent('競合用語');
    expect(suggestedRows[1]).toHaveTextContent('準備完了');
    expect(suggestedRows[2]).toHaveTextContent('重要低信頼');
  });

  it('shows excluded names and moves restored entries back to their confirmed category', async () => {
    const excluded = entry({ status: 'rejected' });
    const restored = { ...excluded, status: 'confirmed' as const };
    const fetchMock = vi.fn(async () => Response.json({ entry: restored }));
    vi.stubGlobal('fetch', fetchMock);
    const onEntriesChange = vi.fn();
    const props = {
      novelId: 'novel-1',
      entriesLoading: false,
      onEntriesChange,
      onReloadEntries: async () => undefined,
      showToast: vi.fn(),
    };
    const legacy = ['term', 'skill', 'honorific'].map((category) =>
      entry({ id: category, status: 'rejected', category, termJa: category, termKo: category })
    );
    const { rerender } = render(
      <GlossaryEntriesTable {...props} entries={[excluded, ...legacy]} />
    );

    fireEvent.click(screen.getByRole('button', { name: /^제외됨 1/ }));
    expect(screen.getByRole('button', { name: /^제외됨 1/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByText('勇者')).toBeVisible();
    for (const item of legacy) expect(screen.queryByText(item.termJa)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '복원' }));

    await waitFor(() => expect(onEntriesChange).toHaveBeenCalledWith([restored, ...legacy]));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/novels/novel-1/glossary/entries/entry-1',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ status: 'confirmed', confidence: 1 }),
      })
    );
    rerender(<GlossaryEntriesTable {...props} entries={[restored, ...legacy]} />);
    expect(screen.queryByText('勇者')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^캐릭터 1/ }));
    expect(screen.getByText('勇者')).toBeVisible();
  });

  it('adds reading and notes and clears them through the inline editor', async () => {
    const created = entry({ reading: 'ゆうしゃ', notes: '부두령에게 존댓말' });
    const cleared = { ...created, reading: null, notes: null };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ entry: created }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ entry: cleared }));
    vi.stubGlobal('fetch', fetchMock);
    const onEntriesChange = vi.fn();
    const props = {
      novelId: 'novel-1',
      entriesLoading: false,
      onEntriesChange,
      onReloadEntries: async () => undefined,
      showToast: vi.fn(),
    };
    const { rerender } = render(<GlossaryEntriesTable {...props} entries={[]} />);

    const form = within(screen.getByRole('form', { name: '추가' }));
    fireEvent.change(form.getByRole('textbox', { name: '일본어' }), {
      target: { value: created.termJa },
    });
    fireEvent.change(form.getByRole('textbox', { name: '한국어' }), {
      target: { value: created.termKo },
    });
    const addReading = form.getByRole('textbox', { name: '독음·후리가나' });
    const addNotes = form.getByRole('textbox', { name: '항목 메모' });
    expect(addNotes).toHaveAttribute('maxlength', '80');
    fireEvent.change(addReading, { target: { value: ' ゆうしゃ ' } });
    fireEvent.change(addNotes, { target: { value: ' 부두령에게 존댓말 ' } });
    fireEvent.click(form.getByRole('button', { name: '추가' }));
    await waitFor(() => expect(onEntriesChange).toHaveBeenCalledWith([created]));
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/novels/novel-1/glossary/entries',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          termJa: created.termJa,
          termKo: created.termKo,
          reading: created.reading,
          notes: created.notes,
          category: 'character',
          status: 'confirmed',
          importance: 3,
        }),
      })
    );
    expect(addReading).toHaveValue('');
    expect(addNotes).toHaveValue('');

    rerender(<GlossaryEntriesTable {...props} entries={[created]} />);
    fireEvent.click(screen.getByRole('button', { name: /^캐릭터 1/ }));
    expect(screen.getByText(created.notes!)).toBeVisible();
    fireEvent.click(screen.getByText(created.termJa));
    const row = within(screen.getAllByRole('row')[1]);
    const editReading = row.getByRole('textbox', { name: '독음·후리가나' });
    const editNotes = row.getByRole('textbox', { name: '항목 메모' });
    expect(editReading).toHaveValue(created.reading);
    expect(editNotes).toHaveValue(created.notes);
    expect(editNotes).toHaveAttribute('maxlength', '80');
    fireEvent.change(editReading, { target: { value: '' } });
    fireEvent.change(editNotes, { target: { value: '' } });
    fireEvent.click(row.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(onEntriesChange).toHaveBeenCalledWith([cleared]));
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/novels/novel-1/glossary/entries/entry-1',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          termJa: created.termJa,
          termKo: created.termKo,
          reading: '',
          notes: '',
          category: 'character',
          importance: 3,
        }),
      })
    );
  });
});
