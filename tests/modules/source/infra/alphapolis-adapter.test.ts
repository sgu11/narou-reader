import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  alphapolisAdapter,
  parseEpisodePageContext,
  parseRankingPage,
  parseWorkPage,
} from '@/modules/source/infra/alphapolis-adapter';
import { parseAlphaPolisBody } from '@/modules/source/infra/alphapolis-body-parser';

const workId = '1/101';
const workUrl = 'https://www.alphapolis.co.jp/novel/1/101';
const cover = {
  content: { id: 101, title: 'Sample work', user: { name: 'Sample author' } },
  chapterEpisodes: [
    {
      title: 'First chapter',
      chapterId: 1,
      episodes: [
        {
          episodeNo: 903,
          url: '/novel/1/101/episode/903',
          mainTitle: 'First episode',
          isPublic: true,
          dispOrder: 1,
          upTime: '2026-01-01T00:00:00Z',
        },
        {
          episodeNo: 901,
          url: '/novel/1/101/episode/901',
          mainTitle: 'Private episode',
          isPublic: false,
          dispOrder: 2,
        },
      ],
    },
    {
      title: 'Second chapter',
      chapterId: 2,
      episodes: [
        {
          episodeNo: 902,
          url: '/novel/1/101/episode/902',
          mainTitle: 'Second episode',
          isPublic: true,
          dispOrder: 3,
        },
      ],
    },
  ],
};
const workHtml = `
  <script type="application/json" id="app-cover-data">${JSON.stringify(cover)}</script>
  <div class="content-info"><div class="abstract">Sample summary</div></div>
  <span class="content-status">完結</span>`;
const bodyToken = '0123456789abcdef0123456789abcdef';
const csrfToken = 'SyntheticCsrfToken123456789';
const episodeHtml = `
  <h2 class="episode-title">First episode</h2>
  <script>
    const body = { 'token': '${bodyToken}' };
    const headers = { 'X-CSRF-TOKEN': '${csrfToken}' };
  </script>`;
const setCookie = 'session=demo; Expires=Wed, 01 Jan 2031 00:00:00 GMT,csrf=demo; Path=/';
const bodyHtml =
  'first<br>line<br><br><ruby>漢字<rp>（</rp><rt>かんじ</rt><rp>）</rp></ruby><br><br>last';

afterEach(() => vi.unstubAllGlobals());

describe('alphapolisAdapter identity', () => {
  it('declares the right site identity', () => {
    expect(alphapolisAdapter.site).toBe('alphapolis');
    expect(alphapolisAdapter.supportedPeriods).toEqual(['hot']);
  });

  it('matches alphapolis URLs', () => {
    expect(alphapolisAdapter.matchUrl(workUrl)).toBe(workId);
    expect(alphapolisAdapter.matchUrl(`${workUrl}/episode/903`)).toBe(workId);
    expect(alphapolisAdapter.matchUrl('https://kakuyomu.jp/works/1')).toBeNull();
  });

  it('matches bare composite ids', () => {
    expect(alphapolisAdapter.matchBareId(workId)).toBe(workId);
    expect(alphapolisAdapter.matchBareId('n1234ab')).toBeNull();
    expect(alphapolisAdapter.matchBareId('1234567890')).toBeNull();
  });

  it('builds expected URLs', () => {
    expect(alphapolisAdapter.buildNovelUrl(workId)).toBe(workUrl);
    expect(
      alphapolisAdapter.buildEpisodeUrl(workId, { episodeNumber: 1, sourceEpisodeId: '903' })
    ).toBe(`${workUrl}/episode/903`);
  });
});

describe('parseWorkPage', () => {
  it('extracts the cover JSON, summary and completion status', () => {
    expect(parseWorkPage(workHtml)).toEqual({
      cover,
      summary: 'Sample summary',
      isCompleted: true,
    });
    expect(parseWorkPage(workHtml.replace('完結', '連載中')).isCompleted).toBe(false);
  });

  it('lists public episodes in chapter order with sequential ordinals', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(workHtml)));

    await expect(alphapolisAdapter.fetchEpisodeList(workId)).resolves.toEqual([
      {
        episodeNumber: 1,
        sourceEpisodeId: '903',
        title: 'First episode',
        sourceUrl: `${workUrl}/episode/903`,
        sourceUpdatedAt: '2026-01-01T00:00:00Z',
      },
      {
        episodeNumber: 2,
        sourceEpisodeId: '902',
        title: 'Second episode',
        sourceUrl: `${workUrl}/episode/902`,
        sourceUpdatedAt: null,
      },
    ]);
  });
});

describe('parseEpisodePageContext', () => {
  it('extracts the body token, CSRF token, cookies, and title', () => {
    expect(parseEpisodePageContext(episodeHtml, setCookie)).toEqual({
      token: bodyToken,
      csrfToken,
      cookies: 'session=demo; csrf=demo',
      title: 'First episode',
    });
  });

  it('passes the episode credentials to the body POST', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(episodeHtml, { headers: { 'Set-Cookie': setCookie } }))
      .mockResolvedValueOnce(new Response(bodyHtml));
    vi.stubGlobal('fetch', fetch);
    const episodeUrl = `${workUrl}/episode/903`;

    await expect(
      alphapolisAdapter.fetchEpisodeContent(workId, { episodeNumber: 1, sourceEpisodeId: '903' })
    ).resolves.toMatchObject({
      title: 'First episode',
      rawHtml: '<p>first<br/>line</p>\n<p>漢字</p>\n<p>last</p>',
      normalizedText: 'first\nline\n漢字\nlast',
    });
    expect(fetch).toHaveBeenNthCalledWith(1, episodeUrl, expect.any(Object));
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      'https://www.alphapolis.co.jp/novel/episode_body',
      expect.objectContaining({
        method: 'POST',
        body: `episode=903&token=${bodyToken}`,
        headers: expect.objectContaining({
          'X-CSRF-TOKEN': csrfToken,
          Cookie: 'session=demo; csrf=demo',
          Referer: episodeUrl,
        }),
      })
    );
  });
});

describe('parseAlphaPolisBody', () => {
  it('splits double breaks into paragraphs, keeps single line breaks, and strips ruby readings', () => {
    expect(parseAlphaPolisBody(bodyHtml)).toEqual({
      paragraphs: ['first\nline', '漢字', 'last'],
      normalizedText: 'first\nline\n漢字\nlast',
    });
  });
});

describe('parseRankingPage', () => {
  it('deduplicates legacy HOT cards and preserves their rank through 100', () => {
    const ranks = Array.from({ length: 101 }, (_, index) => ({
      id: `1/${1101 - index}`,
      title: `Sample work ${index + 1}`,
    }));
    const duplicate = { ...ranks[0], title: 'Repeated title' };
    const html = [ranks[0], duplicate, ...ranks.slice(1)]
      .map(
        ({ id, title }) => `
          <section class="section novels">
            <div class="head is-rank"></div>
            <div class="content-title"><h3 class="title"><a href="/novel/${id}">${title}</a></h3></div>
          </section>`
      )
      .join('');

    for (const limit of [20, 100]) {
      expect(parseRankingPage(html, limit).map(({ id, title }) => ({ id, title }))).toEqual(
        ranks.slice(0, limit)
      );
    }
  });

  it('uses ranked titles and ignores other links in the current HOT layout', () => {
    const html = `
      <a href="/novel/9/99">Promotion</a>
      <div class="p-hot-ranking__contents">
        <section class="c-content">
          <a href="/novel/1/10">Cover</a>
          <h3 class="c-content__title"><a href="/novel/1/10">First title</a></h3>
          <div class="c-content__abstract">First paragraph

Second paragraph</div>
        </section>
        <section class="c-content">
          <h3 class="c-content__title"><a href="/novel/2/20">Second title</a></h3>
        </section>
      </div>`;
    const items = parseRankingPage(html, 100);
    const detail = parseWorkPage(
      workHtml.replace(
        'class="abstract">Sample summary',
        'class="p-content-info__abstract">First paragraph\n\nSecond paragraph'
      )
    );
    expect(items).toMatchObject([
      { id: '1/10', title: 'First title', summary: detail.summary },
      { id: '2/20', title: 'Second title', summary: '' },
    ]);
    expect(detail.summary).toBe('First paragraph\n\nSecond paragraph');
  });
});
