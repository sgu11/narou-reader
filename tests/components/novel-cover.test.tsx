// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NovelCover, stripLeadingBrackets } from '@/components/novel-cover';

describe('NovelCover', () => {
  it('strips leading editorial bracket prefixes before choosing a monogram', () => {
    expect(stripLeadingBrackets('【連載版】聖女はもう死んでいる')).toBe('聖女はもう死んでいる');
    expect(stripLeadingBrackets('【書籍化進行中】『異世界転生』')).toBe('異世界転生』');
  });

  it('renders a book-cloth monogram from the cleaned title without bracket characters', () => {
    const { container } = render(
      <NovelCover jp="【連載版】聖女はもう死んでいる" kr={null} ncode="n9635na" />
    );
    expect(container.textContent).toContain('聖');
    expect(container.textContent).not.toContain('連');
  });
});
