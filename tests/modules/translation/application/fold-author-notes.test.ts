import { describe, it, expect } from 'vitest';
import {
  buildFoldedSource,
  parseFoldedTranslation,
} from '@/modules/translation/application/fold-author-notes';

describe('buildFoldedSource', () => {
  it('wraps preface, main, and afterword in section markers', () => {
    const folded = buildFoldedSource({
      mainText: '本文です。',
      prefaceText: '前書きです。',
      afterwordText: '後書きです。',
    });
    expect(folded).toContain('<<<PREFACE>>>');
    expect(folded).toContain('前書きです。');
    expect(folded).toContain('<<<MAIN>>>');
    expect(folded).toContain('本文です。');
    expect(folded).toContain('<<<AFTERWORD>>>');
    expect(folded).toContain('後書きです。');
  });

  it('omits sections that are absent', () => {
    const folded = buildFoldedSource({ mainText: '本文です。', afterwordText: '後書き。' });
    expect(folded).not.toContain('<<<PREFACE>>>');
    expect(folded).toContain('<<<MAIN>>>');
    expect(folded).toContain('<<<AFTERWORD>>>');
  });
});

describe('parseFoldedTranslation', () => {
  it('extracts all sections back out of a marked-up translation', () => {
    const output = [
      '<<<PREFACE>>>',
      '머리말입니다.',
      '<<<END PREFACE>>>',
      '',
      '<<<MAIN>>>',
      '본문입니다.',
      '',
      '둘째 문단.',
      '<<<END MAIN>>>',
      '',
      '<<<AFTERWORD>>>',
      '후기입니다.',
      '<<<END AFTERWORD>>>',
    ].join('\n');

    const parsed = parseFoldedTranslation(output, {
      hasPreface: true,
      hasAfterword: true,
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.preface).toBe('머리말입니다.');
    expect(parsed!.main).toBe('본문입니다.\n\n둘째 문단.');
    expect(parsed!.afterword).toBe('후기입니다.');
  });

  it('returns null when an expected section marker is missing', () => {
    const output = '<<<MAIN>>>\n본문만 있습니다.\n<<<END MAIN>>>';
    expect(parseFoldedTranslation(output, { hasPreface: true, hasAfterword: false })).toBeNull();
  });

  it('falls back when markers are present but a requested author note is empty', () => {
    const main = '<<<MAIN>>>\n본문.\n<<<END MAIN>>>';
    const emptyPreface = `<<<PREFACE>>>\n　\n<<<END PREFACE>>>\n\n${main}`;
    const emptyAfterword = `${main}\n\n<<<AFTERWORD>>>\n\n<<<END AFTERWORD>>>`;
    expect(
      parseFoldedTranslation(emptyPreface, { hasPreface: true, hasAfterword: false })
    ).toBeNull();
    expect(
      parseFoldedTranslation(emptyAfterword, { hasPreface: false, hasAfterword: true })
    ).toBeNull();
  });

  it('returns null when the main section is missing entirely', () => {
    expect(
      parseFoldedTranslation('그냥 텍스트', { hasPreface: false, hasAfterword: false })
    ).toBeNull();
  });

  it('preserves intentional leading and trailing blank lines inside <<<MAIN>>>', () => {
    const output = '<<<MAIN>>>\n\n본문 첫 줄.\n\n<<<END MAIN>>>';
    const parsed = parseFoldedTranslation(output, {
      hasPreface: false,
      hasAfterword: false,
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.main).toBe('\n본문 첫 줄.\n');
  });

  it('tolerates extra commentary outside the markers', () => {
    const output = '물론입니다!\n<<<MAIN>>>\n본문.\n<<<END MAIN>>>\n이상입니다.';
    const parsed = parseFoldedTranslation(output, {
      hasPreface: false,
      hasAfterword: false,
    });
    expect(parsed!.main).toBe('본문.');
    expect(parsed!.preface).toBeNull();
    expect(parsed!.afterword).toBeNull();
  });
});
