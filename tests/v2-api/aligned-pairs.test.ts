import { describe, expect, it } from 'vitest';
import type { ReaderPayload } from '@/modules/reader/api/schemas';
import { buildAlignedPairs } from '@/modules/v2/application/get-reader-episode';

const episode: ReaderPayload['episode'] = {
  id: 'a8314c83-6b8c-48e7-bd64-26c1bb095ff2',
  episodeNumber: 1,
  titleJa: null,
  titleKo: null,
  sourceTextJa: '最初の行\r\n\r\n二番目の行',
  prefaceJa: '前書き',
  afterwordJa: '後書き',
};
const translation: NonNullable<ReaderPayload['translation']> = {
  id: 'a385c5cf-9c68-4ac2-ade5-b2c60cd98733',
  status: 'available',
  translatedText: '첫 줄\n\n둘째 줄',
  translatedPreface: '머리말',
  translatedAfterword: '후기',
  provider: 'deepseek',
  modelName: 'deepseek-chat',
  errorMessage: null,
  hasWarnings: false,
};

describe('reader paragraph alignment', () => {
  it('keeps section boundaries, ordered pairs, and original line offsets', () => {
    expect(buildAlignedPairs({ episode, translation })).toEqual([
      { id: 'preface-0', section: 'preface', lineIndex: 0, ja: '前書き', ko: '머리말' },
      { id: 'body-0', section: 'body', lineIndex: 0, ja: '最初の行', ko: '첫 줄' },
      { id: 'body-2', section: 'body', lineIndex: 2, ja: '二番目の行', ko: '둘째 줄' },
      { id: 'afterword-0', section: 'afterword', lineIndex: 0, ja: '後書き', ko: '후기' },
    ]);
  });

  it('aligns around an extra Korean paragraph and preserves a Japanese-only section', () => {
    const pairs = buildAlignedPairs({
      episode: { ...episode, sourceTextJa: '「1番、準備はいい？」\n\n「2番、準備完了！」' },
      translation: {
        ...translation,
        translatedText: '「1번, 준비됐어?」\n\n번역자 메모\n\n「2번, 준비 완료!」',
        translatedAfterword: null,
      },
    });

    expect(pairs.filter(({ section }) => section === 'body')).toEqual([
      {
        id: 'body-0',
        section: 'body',
        lineIndex: 0,
        ja: '「1番、準備はいい？」',
        ko: '「1번, 준비됐어?」',
      },
      { id: 'body-ko-extra-2', section: 'body', lineIndex: 2, ja: '', ko: '번역자 메모' },
      {
        id: 'body-2',
        section: 'body',
        lineIndex: 2,
        ja: '「2番、準備完了！」',
        ko: '「2번, 준비 완료!」',
      },
    ]);
    expect(pairs.at(-1)).toMatchObject({ section: 'afterword', ja: '後書き', ko: '' });
  });

  it('returns no pairs without an available edition containing translated text', () => {
    expect(buildAlignedPairs({ episode, translation: null })).toEqual([]);
    expect(
      buildAlignedPairs({ episode, translation: { ...translation, status: 'processing' } })
    ).toEqual([]);
    expect(
      buildAlignedPairs({
        episode,
        translation: {
          ...translation,
          translatedText: ' ',
          translatedPreface: null,
          translatedAfterword: null,
        },
      })
    ).toEqual([]);
  });
});
