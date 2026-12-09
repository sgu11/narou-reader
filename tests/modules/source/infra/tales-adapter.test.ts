import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseInput } from '@/modules/source/infra/registry';
import { talesAdapter } from '@/modules/source/infra/tales-adapter';

const id = 'sample_writer/w123456789abc';
const origin = 'https://tales.note.com';
const first = 'e123456789abc';
const second = 'e23456789abcd';

afterEach(() => vi.unstubAllGlobals());

describe('Tales adapter', () => {
  it('registers a work and an episode URL against the same source ID', () => {
    expect(parseInput(`${origin}/${id}`)).toEqual({ site: 'tales', id });
    expect(parseInput(`${origin}/${id}/episodes/${first}?ref=rank`)).toEqual({ site: 'tales', id });
    expect(parseInput(id)).toEqual({ site: 'tales', id });
    expect(parseInput(`https://tales.note.com.invalid/${id}`)).toBeNull();
    expect(parseInput(`${origin}/${id}/anything`)).toBeNull();
  });

  it('parses work details and ordered chapter links from the public contents', async () => {
    const workHtml = `
      <main><h1>試験作品</h1>
      <div data-sentry-component="WorkStats"><ul><li>2話</li><li>完結</li></ul></div>
      <div data-sentry-component="WorkCreatorProfile"><a href="/sample_writer"></a><a href="/sample_writer">試験作者</a></div>
      <div data-sentry-component="WorkIntroduction"><p>公開あらすじ</p></div>
      <div data-sentry-component="TableOfContents">
        <li data-sentry-component="TableOfContentItem">
          <a href="/${id}/episodes/${first}"><span><span>第一話</span><time datetime="2026-12-01 10:00:00"></time></span></a>
        </li>
        <li data-sentry-component="TableOfContentItem">
          <a href="/${id}/episodes/${second}"><span><span>第二話</span><time datetime="2026-12-03 11:15:00"></time></span></a>
        </li>
      </div></main>`;
    const fetch = vi.fn(async () => new Response(workHtml));
    vi.stubGlobal('fetch', fetch);

    await expect(talesAdapter.fetchNovelMetadata(id)).resolves.toMatchObject({
      id,
      title: '試験作品',
      authorName: '試験作者',
      summary: '公開あらすじ',
      totalEpisodes: 2,
      isCompleted: true,
      firstPublishedAt: '2026-12-01T01:00:00.000Z',
      lastUpdatedAt: '2026-12-03T02:15:00.000Z',
      novelUpdatedAt: null,
    });
    const contents = await talesAdapter.fetchEpisodeList(id);
    expect(contents).toEqual([
      {
        episodeNumber: 1,
        sourceEpisodeId: first,
        title: '第一話',
        sourceUrl: `${origin}/${id}/episodes/${first}`,
      },
      {
        episodeNumber: 2,
        sourceEpisodeId: second,
        title: '第二話',
        sourceUrl: `${origin}/${id}/episodes/${second}`,
      },
    ]);
  });

  it('keeps blank lines, line breaks and ruby readings in the source representation', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(`
      <article data-sentry-component="EpisodeDetail"><header><h1>第一話</h1></header>
      <div data-sentry-component="EpisodeBody"><div>
        <p><ruby>文字<rt>もじ</rt></ruby><br>本文</p><p><br></p><p>続き</p>
      </div></div></article>`)
    );
    vi.stubGlobal('fetch', fetch);
    const chapter = await talesAdapter.fetchEpisodeContent(id, {
      episodeNumber: 1,
      sourceEpisodeId: first,
    });
    expect(chapter).toMatchObject({ title: '第一話', normalizedText: '文字\n本文\n\n続き' });
    expect(chapter.rawHtml).toContain('<ruby>文字<rt>もじ</rt></ruby>');
    expect(fetch).toHaveBeenCalledWith(`${origin}/${id}/episodes/${first}`, expect.anything());
  });

  it('reads ranking pages in upstream order until it has 90 results', async () => {
    const rankingResponse = (start: number, count: number, cursor: string | null) =>
      new Response(
        JSON.stringify({
          data: {
            searchWorks: {
              edges: Array.from({ length: count }, (_, i) => ({
                node: {
                  slug: `w${String(start + i).padStart(12, '0')}`,
                  title: `作品${start + i}`,
                  creator: { noteUserInfo: { urlname: 'sample_writer', nickname: '試験作者' } },
                  episodeCount: 5,
                  isCompleted: false,
                  latestEpisodePublishedAt: 1796264100000,
                },
              })),
              pageInfo: { endCursor: cursor, hasNextPage: cursor !== null },
            },
          },
        })
      );
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(rankingResponse(1, 50, 'page-2'))
      .mockResolvedValueOnce(rankingResponse(51, 40, null));
    vi.stubGlobal('fetch', fetch);

    const items = await talesAdapter.fetchRanking('weekly', 90);
    expect(items).toHaveLength(90);
    expect(items[0].title).toBe('作品1');
    expect(items[0].lastUpdatedAt).toBe('2026-12-03T02:15:00.000Z');
    expect(items.at(-1)?.title).toBe('作品90');
    expect(fetch.mock.calls.map(([url, init]) => [url, JSON.parse(init.body).variables])).toEqual([
      [`${origin}/graphql`, { input: { sortBy: 'WEEKLY_RANKING' }, first: 50 }],
      [`${origin}/graphql`, { input: { sortBy: 'WEEKLY_RANKING' }, first: 40, after: 'page-2' }],
    ]);
  });
});
