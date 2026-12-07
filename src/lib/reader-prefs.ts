export interface ReaderPrefs {
  fontSize: string;
  lineHeight: string;
  paragraphSpacing: string;
  contentWidth: string;
  fontFamily: string;
  fontWeight: string;
}

export interface FontStack {
  value: string;
  name: string;
  preview: string;
  fontFamily: string;
}

export interface ReaderOption {
  value: string;
  label: string;
}

export interface FontSizeOption extends ReaderOption {
  px: number;
}

export interface FontWeightOption extends ReaderOption {
  css: string;
}

export const READER_PREFS_COOKIE = 'reader-prefs';
export const READER_PREFS_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

export const DEFAULT_READER_PREFS: ReaderPrefs = {
  fontSize: '17',
  lineHeight: '1.8',
  paragraphSpacing: '1.0',
  contentWidth: '680',
  fontFamily: 'maruburi',
  fontWeight: 'normal',
};

const LEGACY_FONT_SIZES = new Map([
  ['small', 15],
  ['medium', 17],
  ['large', 19],
  ['xlarge', 21],
]);

export const FONT_SIZE_OPTIONS: ReadonlyArray<FontSizeOption> = Array.from(
  { length: 8 },
  (_, index) => {
    const px = 15 + index;
    return { value: String(px), label: `${px}px`, px };
  }
);

export const LINE_HEIGHT_OPTIONS: ReadonlyArray<ReaderOption> = [
  { value: '1.6', label: '1.6' },
  { value: '1.8', label: '1.8' },
  { value: '2.0', label: '2.0' },
  { value: '2.2', label: '2.2' },
];

export const PARAGRAPH_SPACING_OPTIONS: ReadonlyArray<ReaderOption> = [
  { value: '0', label: '0' },
  { value: '0.5', label: '0.5em' },
  { value: '1.0', label: '1em' },
  { value: '1.5', label: '1.5em' },
  { value: '2.0', label: '2em' },
];

export const CONTENT_WIDTH_OPTIONS: ReadonlyArray<ReaderOption> = [
  { value: '560', label: '560px' },
  { value: '680', label: '680px' },
  { value: '800', label: '800px' },
];

export const FONT_STACKS: ReadonlyArray<FontStack> = [
  {
    value: 'nanum-barun',
    name: 'Nanum Barun Gothic',
    preview: '한글 본문 · 翻訳 · 仮名',
    fontFamily:
      "'Reader Nanum Barun Gothic', 'NanumBarunGothic', 'Nanum Barun Gothic', 'Noto Sans KR', system-ui, sans-serif",
  },
  {
    value: 'maruburi',
    name: 'MaruBuri',
    preview: '한글 본문 · 翻訳 · 仮名',
    fontFamily: "'MaruBuri', 'Noto Serif KR', 'Noto Serif JP', serif",
  },
  {
    value: 'pretendard-jp',
    name: 'Pretendard JP',
    preview: '한글 본문 · 翻訳 · 仮名',
    fontFamily:
      "'Reader Pretendard JP', 'Pretendard Variable', 'Pretendard JP Variable', 'Pretendard', 'Pretendard JP', system-ui, sans-serif",
  },
];

export const FONT_WEIGHT_OPTIONS: ReadonlyArray<FontWeightOption> = [
  { value: 'normal', label: 'Normal', css: '400' },
  { value: 'bold', label: 'Bold', css: '700' },
  { value: 'extrabold', label: 'Extra Bold', css: '800' },
];

export function normalizeReaderPrefs(raw: Partial<ReaderPrefs> | null | undefined): ReaderPrefs {
  const allowed = (key: keyof ReaderPrefs, options: ReadonlyArray<{ value: string }>) =>
    options.find(({ value }) => value === raw?.[key])?.value ?? DEFAULT_READER_PREFS[key];
  const merged = {
    fontSize: String(getFontSizePx(raw?.fontSize)),
    lineHeight: allowed('lineHeight', LINE_HEIGHT_OPTIONS),
    paragraphSpacing: allowed('paragraphSpacing', PARAGRAPH_SPACING_OPTIONS),
    contentWidth: allowed('contentWidth', CONTENT_WIDTH_OPTIONS),
    fontFamily: allowed('fontFamily', FONT_STACKS),
    fontWeight: allowed('fontWeight', FONT_WEIGHT_OPTIONS),
  };

  if (merged.fontFamily === 'maruburi' && merged.fontWeight === 'extrabold') {
    merged.fontWeight = 'bold';
  }

  return merged;
}

export function parseReaderPrefsCookie(rawValue: string | undefined): ReaderPrefs {
  if (!rawValue) return DEFAULT_READER_PREFS;
  try {
    const parsed = JSON.parse(
      rawValue.trimStart().startsWith('{') ? rawValue : decodeURIComponent(rawValue)
    );
    return normalizeReaderPrefs(parsed);
  } catch {
    return DEFAULT_READER_PREFS;
  }
}

export function readReaderPrefsCookie(): ReaderPrefs {
  if (typeof document === 'undefined') return DEFAULT_READER_PREFS;
  const prefix = `${READER_PREFS_COOKIE}=`;
  const match = document.cookie.split('; ').find((cookie) => cookie.startsWith(prefix));
  return parseReaderPrefsCookie(match?.slice(prefix.length));
}

export const READER_PREFS_CHANGED_EVENT = 'reader-prefs-changed';

export function writeReaderPrefsCookie(prefs: ReaderPrefs) {
  const normalized = normalizeReaderPrefs(prefs);
  document.cookie = `${READER_PREFS_COOKIE}=${encodeURIComponent(JSON.stringify(normalized))};path=/;max-age=${READER_PREFS_COOKIE_MAX_AGE};SameSite=Lax`;
  window.dispatchEvent(new CustomEvent(READER_PREFS_CHANGED_EVENT, { detail: normalized }));
}

export function getFontSizePx(value: string | undefined): number {
  return (
    FONT_SIZE_OPTIONS.find((option) => option.value === value)?.px ??
    (value === undefined ? undefined : LEGACY_FONT_SIZES.get(value)) ??
    Number(DEFAULT_READER_PREFS.fontSize)
  );
}

export function getFontStackCss(value: string): string {
  return (
    FONT_STACKS.find((stack) => stack.value === value)?.fontFamily ??
    FONT_STACKS.find((stack) => stack.value === DEFAULT_READER_PREFS.fontFamily)!.fontFamily
  );
}

export function getFontWeightCss(value: string): string {
  return (
    FONT_WEIGHT_OPTIONS.find((weight) => weight.value === value)?.css ?? FONT_WEIGHT_OPTIONS[0].css
  );
}

export function getReaderPrefsCssVars(raw: ReaderPrefs): Record<string, string> {
  const prefs = normalizeReaderPrefs(raw);
  return {
    '--reader-font-size': `${getFontSizePx(prefs.fontSize)}px`,
    '--reader-line-height': prefs.lineHeight,
    '--reader-paragraph-spacing': `${prefs.paragraphSpacing}em`,
    '--reader-content-width': `${prefs.contentWidth}px`,
    '--reader-font-family': getFontStackCss(prefs.fontFamily),
    '--reader-font-weight': getFontWeightCss(prefs.fontWeight),
  };
}

export function readerFontStylesheet(family: string) {
  if (family === 'pretendard-jp' || family === 'nanum-barun') return `/fonts/${family}/reader.css`;
  return null;
}

export function ensureReaderFont(family: string) {
  const href = readerFontStylesheet(family);
  if (!href || document.querySelector(`link[href="${href}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
}

export function applyReaderPrefs(prefs: ReaderPrefs) {
  ensureReaderFont(prefs.fontFamily);
  for (const [property, value] of Object.entries(getReaderPrefsCssVars(prefs))) {
    document.documentElement.style.setProperty(property, value);
  }
}
