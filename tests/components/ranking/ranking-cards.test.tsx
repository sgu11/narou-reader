// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RankingHero } from '@/components/ranking/ranking-hero';
import { RankingRow } from '@/components/ranking/ranking-row';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

describe('RankingHero & RankingRow', () => {
  it('uses the actual source name in the RankingHero external CTA', () => {
    render(
      <RankingHero
        item={{
          rank: 1,
          site: 'kakuyomu',
          sourceId: '1681809308',
          title: '異世界冒険譚',
          authorName: 'Author',
          totalEpisodes: 50,
          isCompleted: false,
          sourceUrl: 'https://kakuyomu.jp/works/1681809308',
          novelId: null,
          rankDelta: 3,
        }}
        titleKo="이세계 모험담"
        translating={false}
        onRegister={() => undefined}
        registering={false}
      />
    );

    const link = screen.getByRole('link', { name: 'Kakuyomu에서 보기 →' });
    expect(link).toHaveAttribute('href', 'https://kakuyomu.jp/works/1681809308');
  });

  it('hides redundant SourcePill on single-source views and makes titles clickable', () => {
    render(
      <RankingRow
        item={{
          rank: 2,
          site: 'syosetu',
          sourceId: 'n9999zz',
          title: '魔法使いの日常',
          authorName: 'Author',
          totalEpisodes: 24,
          isCompleted: false,
          sourceUrl: 'https://ncode.syosetu.com/n9999zz/',
          novelId: null,
          rankDelta: 1,
        }}
        titleKo="마법사의 일상"
        translating={false}
        onRegister={() => undefined}
        registering={false}
        showSourcePill={false}
      />
    );

    expect(screen.queryByText('なろう')).not.toBeInTheDocument();
    const titleLink = screen.getByRole('link', { name: /마법사의 일상/ });
    expect(titleLink).toHaveAttribute('href', 'https://ncode.syosetu.com/n9999zz/');
  });
});
