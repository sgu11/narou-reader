// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { OfflineDownloadButton } from '@/components/offline-download-button';
import { ReaderSettings } from '@/components/reader-settings';
import { ReaderProgressBar } from '@/components/reader/progress-bar';

describe('reader toolbar controls', () => {
  it('renders actual toolbar controls with accessible names', () => {
    render(
      <div>
        <OfflineDownloadButton
          episodeId="episode-1"
          novelId="novel-1"
          episodeNumber={1}
          titleJa="Episode"
          titleKo={null}
          hasTranslation={false}
        />
        <ReaderSettings />
      </div>
    );

    expect(screen.getByRole('button', { name: '오프라인 읽기용 저장' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reader settings|리더 설정/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /glossary|용어집/i })).not.toBeInTheDocument();
  });

  it('closes reader settings from within the panel and restores focus', () => {
    render(<ReaderSettings />);
    const trigger = screen.getByRole('button', { name: /Reader settings|리더 설정/i });
    trigger.focus();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    const option = screen.getByRole('button', { name: /Maruburi/i });
    option.focus();
    fireEvent.keyDown(option, { key: 'Escape' });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(option).not.toBeInTheDocument();
  });

  it('embeds a compact 4-swatch theme picker inside reader settings', () => {
    render(<ReaderSettings />);
    fireEvent.click(screen.getByRole('button', { name: /Reader settings|리더 설정/i }));
    const nightSwatch = screen.getByRole('button', { name: /Night|나이트/i });
    fireEvent.click(nightSwatch);
    expect(document.documentElement.getAttribute('data-theme')).toBe('night');
  });
});

describe('reader volume progress', () => {
  it.each([null, 0, 83])('shows only the episode number for total %s', (total) => {
    render(
      <ReaderProgressBar
        episodeListHref="/novels/book"
        novelTitleJa="Book"
        novelTitleKo={null}
        currentEpisodeNumber={117}
        totalEpisodes={total}
      />
    );

    expect(screen.getByText('#117', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });
});
