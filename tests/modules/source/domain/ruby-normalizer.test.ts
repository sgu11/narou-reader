import { describe, expect, it } from 'vitest';
import {
  extractEmphasisPhrasesFromHtml,
  extractRubyEmphasis,
  extractRubyReadingsFromHtml,
} from '@/modules/source/domain/ruby-normalizer';
import { parseEpisodePage } from '@/modules/source/infra/episode-scraper';
import { parseEpisodeBody } from '@/modules/source/infra/kakuyomu-adapter';
import { parseAlphaPolisBody } from '@/modules/source/infra/alphapolis-body-parser';

describe('ruby-normalizer', () => {
  it('locates only the marked occurrence in the exact reader text', () => {
    const html = [
      '<p>人前で、<ruby>人前<rp>(</rp><rt>・・</rt><rp>)</rp></ruby>という。</p>',
      '<p><br></p>',
      '<p><ruby>漢字<rt>かんじ</rt></ruby>と<ruby>絶<rt>・</rt></ruby><ruby>対<rt>・</rt></ruby></p>',
    ].join('\n');
    const source = '人前で、人前という。\n\n漢字と絶対';
    expect(extractRubyEmphasis(html, source)).toEqual({
      0: [{ start: 4, end: 6 }],
      2: [{ start: 3, end: 5 }],
    });
    expect(extractRubyEmphasis(html, source.replace('という', 'と言う'))).toBeUndefined();
    expect(extractRubyEmphasis('人前(・・)', '人前(・・)')).toBeUndefined();
  });

  it('returns distinct emphasized phrases in source order and combines adjacent emphasis ruby', () => {
    const markup = [
      '<p><ruby>運<rt>・</rt></ruby><ruby>よく<rt>··</rt></ruby>、<ruby>資料<rt>しりょう</rt></ruby>を得た。</p>',
      '<p><br></p>',
      '<p><ruby>運よく<rt>﹅﹅﹅</rt></ruby>、<ruby>違和感がない<rt>・・・・・・</rt></ruby>。</p>',
    ].join('\n');
    const source = '運よく、資料を得た。\r\n\r\n運よく、違和感がない。';

    expect(extractEmphasisPhrasesFromHtml(markup, source)).toEqual(['運よく', '違和感がない']);
    expect(extractEmphasisPhrasesFromHtml(markup, source, 1)).toEqual(['運よく']);
    expect(extractEmphasisPhrasesFromHtml(markup, source, 0)).toEqual([]);
    expect(extractEmphasisPhrasesFromHtml(markup, source.replace('得た', '見た'))).toEqual([]);
    expect(extractEmphasisPhrasesFromHtml(markup, null)).toEqual([]);
    expect(extractEmphasisPhrasesFromHtml(null, source)).toEqual([]);
  });

  it('caps the default phrase list at 25 and skips empty or unmarked bases', () => {
    const numbered = Array.from({ length: 30 }, (_, index) => `語句${index}`);
    const markup =
      '<p><ruby>　<rt>・</rt></ruby><ruby>名前<rt>なまえ</rt></ruby></p>' +
      numbered.map((phrase) => `<p><ruby>${phrase}<rt>・</rt></ruby></p>`).join('');

    expect(extractEmphasisPhrasesFromHtml(markup, ['　名前', ...numbered].join('\n'))).toEqual(
      numbered.slice(0, 25)
    );
  });

  it('strips Syosetu furigana and emphasis dots from normalizedText while retaining rawHtml ruby', () => {
    const html = `
      <html><body>
        <h1 class="p-novel__title">テスト</h1>
        <div class="p-novel__text">
          <p id="L1"><ruby><rb>黒崎</rb><rp>(</rp><rt>くろさき</rt><rp>)</rp></ruby><ruby><rb>一護</rb><rp>(</rp><rt>いちご</rt><rp>)</rp></ruby>は<ruby>魔法<rt>まほう</rt></ruby>を使った。</p>
          <p id="L2"><ruby>絶<rp>(</rp><rt>・</rt><rp>)</rp></ruby><ruby>対<rp>(</rp><rt>・</rt><rp>)</rp></ruby>に負けない。</p>
          <p id="L3"><ruby>彼女<rp>(</rp><rt>アリス</rt><rp>)</rp></ruby>が微笑んだ。</p>
        </div>
      </body></html>
    `;
    const parsed = parseEpisodePage(html);

    expect(parsed.normalizedText).toBe(
      ['黒崎一護は魔法を使った。', '絶対に負けない。', '彼女が微笑んだ。'].join('\n')
    );
    expect(parsed.rawHtml).toContain('<ruby>');
    expect(parsed.rawHtml).toContain('<rt>アリス</rt>');
    expect(extractEmphasisPhrasesFromHtml(parsed.rawHtml, parsed.normalizedText)).toEqual(['絶対']);

    const readings = extractRubyReadingsFromHtml(parsed.rawHtml);
    expect(readings).toEqual([
      { base: '黒崎', reading: 'くろさき' },
      { base: '一護', reading: 'いちご' },
      { base: '魔法', reading: 'まほう' },
      { base: '彼女', reading: 'アリス' },
    ]);
  });

  it('unwraps Kakuyomu emphasisDots and strips ruby readings cleanly', () => {
    const html = `
      <html><body>
        <p class="widget-episodeTitle">第一話</p>
        <div class="widget-episodeBody">
          <p><em class="emphasisDots"><span>絶</span><span>対</span></em>に<ruby><rb>最強の剣</rb><rp>《</rp><rt>エクスカリバー</rt><rp>》</rp></ruby>を抜く。</p>
        </div>
      </body></html>
    `;
    const parsed = parseEpisodeBody(html);

    expect(parsed.normalizedText).toBe('絶対に最強の剣を抜く。');
    expect(extractRubyReadingsFromHtml(parsed.rawHtml)).toEqual([
      { base: '最強の剣', reading: 'エクスカリバー' },
    ]);
  });

  it('strips emphasis-dot ruby in AlphaPolis bodies too', () => {
    const parsed = parseAlphaPolisBody(
      '<ruby>重要<rt>・・</rt></ruby>な<ruby>漢字<rt>かんじ</rt></ruby>'
    );
    expect(parsed.normalizedText).toBe('重要な漢字');
  });

  it('deduplicates repeated ruby pairs and ignores emphasis-only readings', () => {
    const rawHtml = [
      '<p><ruby>絶<rt>﹅</rt></ruby><ruby>対<rt>●</rt></ruby></p>',
      '<p><ruby>魔導書<rt>グリモワール</rt></ruby>と<ruby>魔導書<rt>グリモワール</rt></ruby></p>',
    ].join('\n');
    expect(extractRubyReadingsFromHtml(rawHtml)).toEqual([
      { base: '魔導書', reading: 'グリモワール' },
    ]);
  });
});
