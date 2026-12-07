// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NovelGlossaryEditor } from '@/components/novel-glossary-editor';

const path = '/api/novels/novel-1/glossary';
const name = {
  id: 'entry-1',
  category: 'character',
  status: 'confirmed',
  termJa: '船長',
  termKo: '선장',
};
const legacyNotes = '가'.repeat(2_001);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('NovelGlossaryEditor', () => {
  it('renders the dedicated tab directly and saves trimmed legacy notes', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') return Response.json({ ok: true });
      if (url === path) return Response.json({ glossary: legacyNotes, generatedAt: '2026-01-01' });
      return Response.json({ entries: [name] });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<NovelGlossaryEditor novelId="novel-1" initiallyOpen />);

    expect(screen.getByRole('heading', { name: '글로서리 & 번역 메모' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /글로서리 & 번역 메모/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^생성$/ })).not.toBeInTheDocument();
    const notes = screen.getByRole('textbox', { name: '작품 번역 메모' });
    await waitFor(() => expect(notes).toHaveValue(legacyNotes));
    expect(notes).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/2,001 \/ 2,000/)).toBeVisible();
    expect(screen.getByText('2,000자 이내로 줄이면 저장할 수 있습니다.')).toBeVisible();
    const save = screen.getByRole('button', { name: '저장' });
    expect(save).toBeDisabled();

    const shortened = '가'.repeat(2_000);
    fireEvent.change(notes, { target: { value: shortened } });
    expect(notes).toHaveAttribute('aria-invalid', 'false');
    expect(screen.getByText('2,000 / 2,000')).toBeVisible();
    fireEvent.click(save);

    expect(await screen.findByRole('status')).toHaveTextContent('번역 메모를 저장했습니다.');
    expect(fetchMock).toHaveBeenCalledWith(
      path,
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ glossary: shortened }) })
    );
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/translation-settings');
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain(path + '?estimate=true');
  });

  it('keeps the regular accordion and clears a confirmed draft on save', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') return Response.json({ ok: true });
      return Response.json(url === path ? { glossary: '부두령으로 부른다' } : { entries: [] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);

    render(<NovelGlossaryEditor novelId="novel-1" />);

    const toggle = screen.getByRole('button', { name: /글로서리 & 번역 메모/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('textbox', { name: '작품 번역 메모' })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    const notes = screen.getByRole('textbox', { name: '작품 번역 메모' });
    await waitFor(() => expect(notes).toHaveValue('부두령으로 부른다'));
    const clear = screen.getByRole('button', { name: '비우기' });
    fireEvent.click(clear);
    expect(notes).toHaveValue('부두령으로 부른다');
    fireEvent.click(clear);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(notes).toHaveValue('');
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByRole('status')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      path,
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ glossary: '' }) })
    );
  });

  it.each([
    { label: '원문에서 초안 추출', endpoint: path + '/bootstrap' },
    { label: '번역본에서 후보 추출', endpoint: path },
  ])(
    'queues $label on a populated glossary and refreshes entries without resetting a draft',
    async ({ label, endpoint }) => {
      let resolveJob!: (response: Response) => void;
      const job = new Promise<Response>((resolve) => {
        resolveJob = resolve;
      });
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/jobs/job-1') return job;
        if (init?.method === 'POST') return Response.json({ jobId: 'job-1' }, { status: 202 });
        if (url === path) return Response.json({ glossary: '기존 메모' });
        return Response.json({ entries: [name] });
      });
      vi.stubGlobal('fetch', fetchMock);

      render(<NovelGlossaryEditor novelId="novel-1" initiallyOpen />);

      const notes = screen.getByRole('textbox', { name: '작품 번역 메모' });
      await waitFor(() => expect(notes).toHaveValue('기존 메모'));
      await screen.findByRole('button', { name: /^캐릭터 1/ });
      fireEvent.change(notes, { target: { value: '편집 중인 메모' } });
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(screen.getByRole('button', { name: '추출 중…' })).toBeDisabled();

      await act(async () => {
        resolveJob(Response.json({ status: 'completed', result: { entriesImported: 2 } }));
      });
      const toast = await screen.findByRole('status');
      expect(toast).toHaveClass('bottom-4');
      expect(toast).toHaveTextContent('이름 후보 2개를 등록했습니다.');
      expect(notes).toHaveValue('편집 중인 메모');
      expect(fetchMock).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: 'POST' }));
      expect(fetchMock.mock.calls.filter(([url]) => url === path + '/entries')).toHaveLength(2);
    }
  );

  it('shows localized feedback for entry load and bootstrap failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === path + '/entries' || init?.method === 'POST')
          return Response.json({ error: 'Server error' }, { status: 500 });
        return Response.json({});
      })
    );
    render(<NovelGlossaryEditor novelId="novel-1" initiallyOpen />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('용어집 항목을 불러오지 못했습니다.');
    expect(alert).toHaveClass('bottom-4', 'bg-error', 'text-error-contrast');
    fireEvent.click(screen.getByRole('button', { name: '원문에서 초안 추출' }));
    await waitFor(() =>
      expect(alert).toHaveTextContent('원문에서 인명·지명 후보를 추출하지 못했습니다.')
    );
  });
});
