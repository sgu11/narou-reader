// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { QueryProvider } from '@/components/query-provider';
import { NovelSynopsis } from '@/components/novel/novel-synopsis';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => vi.unstubAllGlobals());

function synopsis(summaryKo: string | null = null) {
  return render(
    <QueryProvider>
      <NovelSynopsis
        novelId="story"
        titleKo="작품"
        summaryJa="日本語の紹介"
        summaryKo={summaryKo}
      />
    </QueryProvider>
  );
}

it('keeps the original readable while translating and replaces the shimmer with Korean', async () => {
  const response = Promise.withResolvers<Response>();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => response.promise)
  );
  const { container } = synopsis();
  expect(screen.getByRole('status')).toHaveTextContent('작품 설명 번역 중');
  expect(container.querySelector('.novel-synopsis-text[aria-busy="true"]')).toHaveTextContent(
    '日本語の紹介'
  );
  response.resolve(Response.json({ summaryKo: '한국어 설명', titleKo: '작품' }));
  expect((await screen.findAllByText('한국어 설명'))[0]).toHaveAttribute('lang', 'ko');
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

it('shows the original and supports retry when translation fails', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(Response.json({ summaryKo: '다시 요청한 설명', titleKo: '작품' }));
  vi.stubGlobal('fetch', fetchMock);
  synopsis();
  expect(await screen.findByRole('alert')).toHaveTextContent('번역하지 못했습니다');
  expect(screen.getAllByText('日本語の紹介')[0]).toHaveAttribute('lang', 'ja');
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect((await screen.findAllByText('다시 요청한 설명'))[0]).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('renders a saved Korean synopsis without requesting translation', () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  synopsis('저장한 설명');
  expect(screen.getAllByText('저장한 설명')[0]).toHaveAttribute('lang', 'ko');
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalled();
});
