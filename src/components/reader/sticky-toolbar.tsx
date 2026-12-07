'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

const SHOW_THRESHOLD_PX = 80;
const SCROLL_DELTA_PX = 6;
const INTERACTIVE_SELECTOR =
  'a, button, input, select, textarea, label, summary, [role="button"], [role="dialog"], [contenteditable="true"], [data-reader-inline-panel]';
const SCROLL_KEYS = new Set([
  'ArrowDown',
  'ArrowUp',
  'PageDown',
  'PageUp',
  'Home',
  'End',
  ' ',
  'Spacebar',
  'j',
  'k',
]);

export function StickyToolbar({ children }: { children: ReactNode }) {
  const [hidden, setHidden] = useState(false);
  const toolbarRef = useRef<HTMLElement>(null);
  const lastY = useRef(0);
  const userScrollIntent = useRef(false);
  const suppressNextClickToggle = useRef(false);

  useEffect(() => {
    lastY.current = window.scrollY;
    userScrollIntent.current = false;
    suppressNextClickToggle.current = false;

    function markUserIntent() {
      userScrollIntent.current = true;
    }

    function onKeyDown(event: KeyboardEvent) {
      if (SCROLL_KEYS.has(event.key)) {
        userScrollIntent.current = true;
      }
    }

    // Capture open popovers before their bubbling mousedown handlers dismiss them.
    function onPointerOrMouseDown(event: MouseEvent) {
      const toolbar = toolbarRef.current;
      const hadOpenPopover = Boolean(toolbar?.querySelector('[aria-expanded="true"]'));
      const hadSelection = Boolean(window.getSelection?.()?.toString().trim());
      if (event.type === 'pointerdown') {
        suppressNextClickToggle.current = hadOpenPopover || hadSelection;
      } else if (hadOpenPopover || hadSelection) {
        suppressNextClickToggle.current = true;
      }

      if (
        event.target === document.documentElement ||
        (typeof event.clientX === 'number' &&
          document.documentElement.clientWidth > 0 &&
          event.clientX >= document.documentElement.clientWidth)
      ) {
        userScrollIntent.current = true;
      }
    }

    function onScroll() {
      const y = window.scrollY;
      if (y <= SHOW_THRESHOLD_PX) {
        setHidden(false);
        lastY.current = y;
        return;
      }

      if (!userScrollIntent.current) {
        lastY.current = y;
        return;
      }

      const dy = y - lastY.current;
      if (Math.abs(dy) < SCROLL_DELTA_PX) return;

      const toolbar = toolbarRef.current;
      const locked =
        toolbar?.contains(document.activeElement) ||
        toolbar?.querySelector('[aria-expanded="true"]');

      if (locked || dy < 0) {
        setHidden(false);
      } else {
        setHidden(true);
      }
      lastY.current = y;
    }

    function onDocumentClick(event: MouseEvent) {
      if (suppressNextClickToggle.current) {
        suppressNextClickToggle.current = false;
        return;
      }
      if (event.defaultPrevented || event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;

      const toolbar = toolbarRef.current;
      if (toolbar?.contains(target)) return;
      if (toolbar?.querySelector('[aria-expanded="true"]')) return;
      if (!target.closest('.reader-area')) return;
      if (target.closest(INTERACTIVE_SELECTOR)) return;

      const selection = window.getSelection?.()?.toString().trim();
      if (selection) return;

      setHidden((prev) => {
        if (prev) return false;
        return window.scrollY > SHOW_THRESHOLD_PX ? true : false;
      });
    }

    window.addEventListener('wheel', markUserIntent, { passive: true });
    window.addEventListener('touchmove', markUserIntent, { passive: true });
    window.addEventListener('keydown', onKeyDown, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('pointerdown', onPointerOrMouseDown, true);
    document.addEventListener('mousedown', onPointerOrMouseDown, true);
    document.addEventListener('click', onDocumentClick);
    return () => {
      window.removeEventListener('wheel', markUserIntent);
      window.removeEventListener('touchmove', markUserIntent);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('pointerdown', onPointerOrMouseDown, true);
      document.removeEventListener('mousedown', onPointerOrMouseDown, true);
      document.removeEventListener('click', onDocumentClick);
    };
  }, []);

  return (
    <nav
      ref={toolbarRef}
      data-sticky-hidden={hidden ? 'true' : 'false'}
      onFocusCapture={() => setHidden(false)}
      className={`sticky top-0 z-20 border-b border-border/70 bg-background/90 backdrop-blur-sm transition-transform duration-200 focus-within:transition-none ${
        hidden ? '-translate-y-full' : ''
      }`}
    >
      {children}
    </nav>
  );
}
