// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { StickyToolbar } from '@/components/reader/sticky-toolbar';

function setScrollY(value: number) {
  Object.defineProperty(window, 'scrollY', {
    configurable: true,
    writable: true,
    value,
  });
}

describe('StickyToolbar', () => {
  beforeEach(() => {
    setScrollY(0);
  });

  it('stays visible during programmatic scroll restoration until real user scroll intent occurs', () => {
    render(
      <div>
        <StickyToolbar>
          <button type="button">Toolbar control</button>
        </StickyToolbar>
        <main className="reader-area">
          <p>Paragraph text</p>
        </main>
      </div>
    );

    const nav = screen.getByRole('navigation');
    expect(nav).toHaveAttribute('data-sticky-hidden', 'false');

    setScrollY(1200);
    fireEvent.scroll(window);
    expect(nav).toHaveAttribute('data-sticky-hidden', 'false');

    fireEvent.wheel(window, { deltaY: 100 });
    setScrollY(1300);
    fireEvent.scroll(window);
    expect(nav).toHaveAttribute('data-sticky-hidden', 'true');

    setScrollY(1200);
    fireEvent.scroll(window);
    expect(nav).toHaveAttribute('data-sticky-hidden', 'false');
  });

  it('toggles visibility when tapping reader prose but ignores interactive controls', () => {
    render(
      <div>
        <StickyToolbar>
          <button type="button">Toolbar control</button>
        </StickyToolbar>
        <main className="reader-area">
          <p>Reader prose line</p>
          <a href="#chapter">Chapter link</a>
        </main>
      </div>
    );

    const nav = screen.getByRole('navigation');
    setScrollY(400);
    fireEvent.wheel(window, { deltaY: 50 });
    fireEvent.scroll(window);
    expect(nav).toHaveAttribute('data-sticky-hidden', 'true');

    fireEvent.click(screen.getByRole('link', { name: 'Chapter link' }));
    expect(nav).toHaveAttribute('data-sticky-hidden', 'true');

    fireEvent.click(screen.getByText('Reader prose line'));
    expect(nav).toHaveAttribute('data-sticky-hidden', 'false');

    fireEvent.click(screen.getByText('Reader prose line'));
    expect(nav).toHaveAttribute('data-sticky-hidden', 'true');
  });

  it('does not hide the toolbar when clicking prose to dismiss an open popover on mousedown', () => {
    function PopoverControl() {
      return (
        <button type="button" aria-expanded="true" onMouseDown={(e) => e.stopPropagation()}>
          Appearance
        </button>
      );
    }

    render(
      <div>
        <StickyToolbar>
          <PopoverControl />
        </StickyToolbar>
        <main className="reader-area">
          <p>Reader prose line</p>
        </main>
      </div>
    );

    const nav = screen.getByRole('navigation');
    const trigger = screen.getByRole('button', { name: 'Appearance' });
    setScrollY(500);

    document.addEventListener(
      'mousedown',
      () => {
        trigger.setAttribute('aria-expanded', 'false');
      },
      { once: true }
    );

    const prose = screen.getByText('Reader prose line');
    fireEvent.mouseDown(prose);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(prose);

    expect(nav).toHaveAttribute('data-sticky-hidden', 'false');

    trigger.setAttribute('aria-expanded', 'true');
    fireEvent.pointerDown(prose, { button: 2 });
    trigger.setAttribute('aria-expanded', 'false');
    fireEvent.pointerDown(prose, { button: 0 });
    fireEvent.mouseDown(prose, { button: 0 });
    fireEvent.click(prose, { button: 0 });
    expect(nav).toHaveAttribute('data-sticky-hidden', 'true');
  });

  it('recognizes End key as user scroll intent', () => {
    render(
      <div>
        <StickyToolbar>
          <button type="button">Toolbar control</button>
        </StickyToolbar>
        <main className="reader-area">
          <p>Paragraph text</p>
        </main>
      </div>
    );

    const nav = screen.getByRole('navigation');
    fireEvent.keyDown(window, { key: 'End' });
    setScrollY(1500);
    fireEvent.scroll(window);
    expect(nav).toHaveAttribute('data-sticky-hidden', 'true');
  });
});
