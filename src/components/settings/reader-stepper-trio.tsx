'use client';

import { useEffect, useState } from 'react';
import { useTranslation, type TranslationKey } from '@/lib/i18n/client';
import {
  applyReaderPrefs,
  CONTENT_WIDTH_OPTIONS,
  DEFAULT_READER_PREFS,
  FONT_SIZE_OPTIONS,
  FONT_WEIGHT_OPTIONS,
  getFontSizePx,
  LINE_HEIGHT_OPTIONS,
  normalizeReaderPrefs,
  PARAGRAPH_SPACING_OPTIONS,
  READER_PREFS_CHANGED_EVENT,
  readReaderPrefsCookie,
  writeReaderPrefsCookie,
  type ReaderPrefs,
} from '@/lib/reader-prefs';

const SIZE_ORDER = FONT_SIZE_OPTIONS.map((option) => option.value);
const LINE_HEIGHT_VALUES = LINE_HEIGHT_OPTIONS.map((option) => option.value);
const PARAGRAPH_SPACING_VALUES = PARAGRAPH_SPACING_OPTIONS.map((option) => option.value);
const WIDTH_VALUES = CONTENT_WIDTH_OPTIONS.map((option) => option.value);

const FONT_WEIGHT_LABEL_KEYS: Record<string, TranslationKey> = {
  normal: 'settings.fontWeightNormal',
  bold: 'settings.fontWeightBold',
  extrabold: 'settings.fontWeightExtraBold',
};

function step<T extends string>(values: ReadonlyArray<T>, current: T, delta: -1 | 1): T {
  const idx = values.indexOf(current);
  if (idx < 0) return current;
  const next = idx + delta;
  if (next < 0 || next >= values.length) return current;
  return values[next];
}

export function ReaderStepperTrio() {
  const { t } = useTranslation();
  const [prefs, setPrefs] = useState<ReaderPrefs>(DEFAULT_READER_PREFS);

  useEffect(() => {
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

  function update(patch: Partial<ReaderPrefs>) {
    const next = normalizeReaderPrefs({ ...readReaderPrefsCookie(), ...patch });
    setPrefs(next);
    writeReaderPrefsCookie(next);
    applyReaderPrefs(next);
  }

  const sizePx = getFontSizePx(prefs.fontSize);
  const weightOptions = FONT_WEIGHT_OPTIONS.filter(
    (fw) => prefs.fontFamily !== 'maruburi' || fw.value !== 'extrabold'
  );

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3 font-mono text-[11px]">
      <Stepper
        label={t('settings.fontSize')}
        value={`${sizePx}px`}
        canDec={prefs.fontSize !== SIZE_ORDER[0]}
        canInc={prefs.fontSize !== SIZE_ORDER[SIZE_ORDER.length - 1]}
        onDec={() =>
          update({
            fontSize: step(SIZE_ORDER, prefs.fontSize, -1),
          })
        }
        onInc={() =>
          update({
            fontSize: step(SIZE_ORDER, prefs.fontSize, 1),
          })
        }
      />
      <div className="inline-flex items-center gap-2">
        <span className="text-[10px] uppercase tracking-[0.18em] text-muted">
          {t('settings.fontWeight')}
        </span>
        <div
          role="group"
          aria-label={t('settings.fontWeight')}
          className="inline-flex overflow-hidden rounded-full border border-border-strong bg-surface p-0.5 font-sans"
        >
          {weightOptions.map((fw) => {
            const active = prefs.fontWeight === fw.value;
            const labelKey = FONT_WEIGHT_LABEL_KEYS[fw.value];
            return (
              <button
                key={fw.value}
                type="button"
                aria-pressed={active}
                onClick={() => update({ fontWeight: fw.value })}
                className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-deep text-accent-contrast'
                    : 'text-secondary hover:bg-surface-strong hover:text-foreground'
                }`}
              >
                {labelKey ? t(labelKey) : fw.label}
              </button>
            );
          })}
        </div>
      </div>
      <Stepper
        label={t('settings.lineHeight')}
        value={prefs.lineHeight}
        canDec={prefs.lineHeight !== LINE_HEIGHT_VALUES[0]}
        canInc={prefs.lineHeight !== LINE_HEIGHT_VALUES[LINE_HEIGHT_VALUES.length - 1]}
        onDec={() => update({ lineHeight: step(LINE_HEIGHT_VALUES, prefs.lineHeight, -1) })}
        onInc={() => update({ lineHeight: step(LINE_HEIGHT_VALUES, prefs.lineHeight, 1) })}
      />
      <Stepper
        label={t('settings.paragraphSpacing')}
        value={`${prefs.paragraphSpacing}em`}
        canDec={prefs.paragraphSpacing !== PARAGRAPH_SPACING_VALUES[0]}
        canInc={
          prefs.paragraphSpacing !== PARAGRAPH_SPACING_VALUES[PARAGRAPH_SPACING_VALUES.length - 1]
        }
        onDec={() =>
          update({ paragraphSpacing: step(PARAGRAPH_SPACING_VALUES, prefs.paragraphSpacing, -1) })
        }
        onInc={() =>
          update({ paragraphSpacing: step(PARAGRAPH_SPACING_VALUES, prefs.paragraphSpacing, 1) })
        }
      />
      <Stepper
        label={t('settings.contentWidth')}
        value={`${prefs.contentWidth}px`}
        canDec={prefs.contentWidth !== WIDTH_VALUES[0]}
        canInc={prefs.contentWidth !== WIDTH_VALUES[WIDTH_VALUES.length - 1]}
        onDec={() => update({ contentWidth: step(WIDTH_VALUES, prefs.contentWidth, -1) })}
        onInc={() => update({ contentWidth: step(WIDTH_VALUES, prefs.contentWidth, 1) })}
      />
    </div>
  );
}

function Stepper({
  label,
  value,
  onDec,
  onInc,
  canDec,
  canInc,
}: {
  label: string;
  value: string;
  onDec: () => void;
  onInc: () => void;
  canDec: boolean;
  canInc: boolean;
}) {
  return (
    <div className="inline-flex items-center gap-2">
      <span className="text-[10px] uppercase tracking-[0.18em] text-muted">{label}</span>
      <div className="inline-flex overflow-hidden rounded-full border border-border-strong">
        <button
          type="button"
          onClick={onDec}
          disabled={!canDec}
          aria-label={`${label} −`}
          className="border-0 bg-transparent px-3 py-1 text-secondary transition-colors hover:bg-surface-strong disabled:opacity-40"
        >
          −
        </button>
        <span className="border-x border-border-strong bg-surface px-3 py-1 text-foreground">
          {value}
        </span>
        <button
          type="button"
          onClick={onInc}
          disabled={!canInc}
          aria-label={`${label} +`}
          className="border-0 bg-transparent px-3 py-1 text-secondary transition-colors hover:bg-surface-strong disabled:opacity-40"
        >
          +
        </button>
      </div>
    </div>
  );
}
