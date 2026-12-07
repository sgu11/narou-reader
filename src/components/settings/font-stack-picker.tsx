'use client';

import { useEffect, useState } from 'react';
import {
  applyReaderPrefs,
  DEFAULT_READER_PREFS,
  FONT_STACKS,
  ensureReaderFont,
  normalizeReaderPrefs,
  READER_PREFS_CHANGED_EVENT,
  readReaderPrefsCookie,
  writeReaderPrefsCookie,
  type ReaderPrefs,
} from '@/lib/reader-prefs';

export function FontStackPicker() {
  const [prefs, setPrefs] = useState<ReaderPrefs>(DEFAULT_READER_PREFS);

  useEffect(() => {
    FONT_STACKS.forEach(({ value }) => ensureReaderFont(value));
    const syncFromCookie = () => {
      setPrefs(readReaderPrefsCookie());
    };
    const frame = requestAnimationFrame(syncFromCookie);
    window.addEventListener(READER_PREFS_CHANGED_EVENT, syncFromCookie);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener(READER_PREFS_CHANGED_EVENT, syncFromCookie);
    };
  }, []);

  function pick(value: string) {
    const next = normalizeReaderPrefs({ ...readReaderPrefsCookie(), fontFamily: value });
    setPrefs(next);
    writeReaderPrefsCookie(next);
    applyReaderPrefs(next);
  }

  return (
    <div className="grid grid-cols-1 gap-3 @md:grid-cols-2 @xl:grid-cols-3">
      {FONT_STACKS.map((s) => {
        const active = prefs.fontFamily === s.value;
        return (
          <button
            key={s.value}
            type="button"
            aria-pressed={active}
            onClick={() => pick(s.value)}
            className={`flex min-w-0 flex-col gap-2 rounded-xl border bg-surface px-4 py-3.5 text-left transition-all ${
              active
                ? 'border-accent shadow-[0_0_0_3px_var(--accent-soft)]'
                : 'border-border hover:border-border-strong'
            }`}
          >
            <span
              className="text-[16px] wrap-break-word leading-snug text-foreground"
              style={{ fontFamily: s.fontFamily }}
            >
              {s.preview}
            </span>
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
              {s.name}
            </span>
          </button>
        );
      })}
    </div>
  );
}
