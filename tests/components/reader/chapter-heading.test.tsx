// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ChapterHeading } from '@/components/reader/chapter-heading';

describe('ChapterHeading', () => {
  it('deduplicates redundant episode-number titles in KO', () => {
    render(<ChapterHeading episodeNumber={9} titleJa="第九話" titleKo="제9화" locale="ko" />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('제 9화');
    expect(screen.queryByText(/ep 09/i)).not.toBeInTheDocument();
  });

  it('renders clean EN eyebrow when the chapter has a distinct title', () => {
    render(<ChapterHeading episodeNumber={42} titleJa="旅立ちの朝" titleKo={null} locale="en" />);
    expect(screen.getByText('Chapter 42')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('旅立ちの朝');
  });

  it('shows KO title primary + JA secondary when locale is ko and both are distinct', () => {
    render(<ChapterHeading episodeNumber={1} titleJa="始まり" titleKo="시작" locale="ko" />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('시작');
    expect(screen.getByText('始まり')).toBeInTheDocument();
    expect(screen.getByText('제 1화')).toBeInTheDocument();
  });

  it('omits read-time estimate when charCount is absent or zero', () => {
    const { container } = render(
      <ChapterHeading episodeNumber={1} titleJa="x" titleKo={null} locale="en" charCount={0} />
    );
    expect(container.textContent).not.toContain('min read');
    expect(container.textContent).not.toContain('字');
  });

  it('renders localized read-time estimate from charCount', () => {
    render(
      <ChapterHeading
        episodeNumber={12}
        titleJa="旅立ち"
        titleKo="출발"
        locale="ko"
        charCount={4000}
      />
    );
    expect(screen.getByText('제 12화 · 약 8분')).toBeInTheDocument();
  });

  it('deduplicates bare numeric titles matching the episode number', () => {
    render(
      <ChapterHeading
        episodeNumber={125}
        titleJa="125"
        titleKo="125"
        locale="ko"
        charCount={2500}
      />
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('제 125화');
    expect(screen.getByText('약 5분')).toBeInTheDocument();
    expect(screen.queryByText('125')).not.toBeInTheDocument();
  });
});
