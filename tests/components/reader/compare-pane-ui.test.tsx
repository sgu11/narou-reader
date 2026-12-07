// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ComparePane } from '@/components/reader/compare-pane';

afterEach(cleanup);

it('labels same-model versions and toggles the aligned Japanese source above every pair', () => {
  const { container } = render(
    <ComparePane
      exitCompareHref="/reader/episode"
      locale="ko"
      sourceParagraphs={['第一行', '', '第二行']}
      primary={{
        modelName: 'provider/model',
        translatedText: '첫 줄\n\n다음 줄',
        isCanonical: true,
        origin: 'reviewed-repair',
        completedAt: '2026-12-07T05:02:00Z',
      }}
      compare={{
        modelName: 'provider/model',
        translatedText: '처음\n다음',
        translatedPreface: null,
        translatedAfterword: null,
        origin: 'initial',
        completedAt: '2026-12-06T03:05:00Z',
      }}
    />
  );
  const headings = container.querySelectorAll('h3');
  expect(headings).toHaveLength(2);
  expect(headings[0]).toHaveTextContent(/model.*대표.*줄수정.*12\.07 14:02/);
  expect(headings[1]).toHaveTextContent(/model.*최초.*12\.06 12:05/);
  expect(within(headings[0]).getByText('12.07 14:02')).toHaveAttribute(
    'datetime',
    '2026-12-07T05:02:00Z'
  );
  expect(container.querySelector('p[lang=ja]')).toBeNull();
  const toggle = screen.getByRole('button', { name: '원문 함께 보기' });
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect([...container.querySelectorAll('p[lang=ja]')].map((node) => node.textContent)).toEqual([
    '第一行',
    '第二行',
  ]);
  expect(screen.getByText('第二行').nextElementSibling).toHaveTextContent('다음 줄');
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(screen.queryByText('第二行')).toBeNull();
});
