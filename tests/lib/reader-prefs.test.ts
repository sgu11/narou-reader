import { describe, expect, it } from 'vitest';
import {
  DEFAULT_READER_PREFS,
  FONT_SIZE_OPTIONS,
  FONT_STACKS,
  getFontSizePx,
  getFontStackCss,
  getReaderPrefsCssVars,
  parseReaderPrefsCookie,
  normalizeReaderPrefs,
} from '@/lib/reader-prefs';

describe('reader prefs', () => {
  it('uses one shared default width and font size for reader controls', () => {
    expect(DEFAULT_READER_PREFS.contentWidth).toBe('680');
    expect(normalizeReaderPrefs(null).contentWidth).toBe('680');
    expect(getFontSizePx(DEFAULT_READER_PREFS.fontSize)).toBe(17);
  });

  it('normalizes saved partial prefs over the shared defaults', () => {
    expect(
      normalizeReaderPrefs({
        contentWidth: '560',
        fontSize: 'large',
      })
    ).toMatchObject({
      contentWidth: '560',
      fontSize: '19',
      fontFamily: 'maruburi',
    });
  });

  it('parses the client-encoded cookie and the server-decoded value identically', () => {
    const raw = JSON.stringify({ fontSize: 'large', fontWeight: 'extrabold', lineHeight: '2.2' });
    const server = parseReaderPrefsCookie(raw);
    expect(parseReaderPrefsCookie(encodeURIComponent(raw))).toEqual(server);
    expect(getReaderPrefsCssVars(server)).toMatchObject({
      '--reader-font-size': '19px',
      '--reader-font-weight': '700',
      '--reader-line-height': '2.2',
      '--reader-content-width': '680px',
    });
  });

  it('falls back for invalid cookies and filters out unsupported CSS values', () => {
    expect(parseReaderPrefsCookie('%malformed')).toEqual(DEFAULT_READER_PREFS);
    expect(parseReaderPrefsCookie(undefined)).toEqual(DEFAULT_READER_PREFS);
    expect(parseReaderPrefsCookie('{"contentWidth":"1","lineHeight":4,"fontFamily":null}')).toEqual(
      DEFAULT_READER_PREFS
    );
  });

  it('supports each whole-pixel size from 15 to 22 and retains legacy sizes', () => {
    expect(FONT_SIZE_OPTIONS.map(({ px }) => px)).toEqual([15, 16, 17, 18, 19, 20, 21, 22]);
    for (const { value, label } of FONT_SIZE_OPTIONS) {
      const prefs = parseReaderPrefsCookie(JSON.stringify({ fontSize: value }));
      expect(prefs.fontSize).toBe(value);
      expect(getReaderPrefsCssVars(prefs)['--reader-font-size']).toBe(label);
    }
    expect(['small', 'medium', 'large', 'xlarge'].map(getFontSizePx)).toEqual([15, 17, 19, 21]);
    expect(['14', '23', '15.5', '18px', 'unknown'].map(getFontSizePx)).toEqual([
      17, 17, 17, 17, 17,
    ]);
  });

  it('exposes only the critical reader font choices', () => {
    expect(FONT_STACKS.map((stack) => stack.value)).toEqual([
      'nanum-barun',
      'maruburi',
      'pretendard-jp',
    ]);
  });

  it('normalizes stale removed font choices to the default stack', () => {
    const normalized = normalizeReaderPrefs({ fontFamily: 'noto-serif-cjk' });

    expect(normalized.fontFamily).toBe(DEFAULT_READER_PREFS.fontFamily);
    expect(getFontStackCss('noto-serif-cjk')).toBe(
      FONT_STACKS.find((stack) => stack.value === DEFAULT_READER_PREFS.fontFamily)!.fontFamily
    );
  });
});
