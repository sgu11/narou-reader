import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  kakuyomuAdapter,
  parseEpisodeBody,
  parseRankingPage,
} from '@/modules/source/infra/kakuyomu-adapter';
import { parseWorkPage } from '@/modules/source/infra/kakuyomu-apollo';

const workId = '1000000000000000001';
const workUrl = `https://kakuyomu.jp/works/${workId}`;
const author = { __ref: 'UserAccount:sample' };
const firstEpisode = { id: '1000000000000000203', title: 'First episode' };
const secondEpisode = { id: '1000000000000000201', title: 'Second episode' };
const lastEpisode = { id: '1000000000000000202', title: 'Last episode' };
const firstPublishedAt = '2026-01-01T00:00:00Z';
const lastPublishedAt = '2026-01-02T00:00:00Z';
const workEntity = {
  id: workId,
  title: 'Sample work',
  introduction: 'Sample summary',
  catchphrase: 'Sample tagline',
  publishedAt: firstPublishedAt,
  lastEpisodePublishedAt: lastPublishedAt,
  serialStatus: 'COMPLETED',
  publicEpisodeCount: 3,
  totalCharacterCount: 300,
  author,
  tableOfContentsV2: [
    { __ref: 'TableOfContentsChapter:root' },
    { __ref: 'TableOfContentsChapter:sample' },
  ],
};
const workState = {
  [author.__ref]: { name: 'sample-account', activityName: 'Sample author' },
  'TableOfContentsChapter:sample': {
    chapter: { __ref: 'Chapter:sample' },
    episodeUnions: [secondEpisode, lastEpisode].map(({ id }) => ({ __ref: `Episode:${id}` })),
  },
  'TableOfContentsChapter:root': { episodeUnions: [{ __ref: `Episode:${firstEpisode.id}` }] },
  'Chapter:sample': { title: 'Sample chapter', level: 1 },
  [`Episode:${lastEpisode.id}`]: { ...lastEpisode, publishedAt: lastPublishedAt },
  [`Episode:${secondEpisode.id}`]: secondEpisode,
  [`Episode:${firstEpisode.id}`]: { ...firstEpisode, publishedAt: firstPublishedAt },
};

function apolloHtml(state: Record<string, unknown>) {
  const data = { props: { pageProps: { __APOLLO_STATE__: state } } };
  return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;
}

describe('kakuyomuAdapter identity', () => {
  it('declares the right site identity', () => {
    expect(kakuyomuAdapter.site).toBe('kakuyomu');
    expect(kakuyomuAdapter.isAdult).toBe(false);
    expect(kakuyomuAdapter.supportedPeriods).toEqual([
      'daily',
      'weekly',
      'monthly',
      'yearly',
      'entire',
    ]);
  });

  it('matches a kakuyomu work or episode URL', () => {
    expect(kakuyomuAdapter.matchUrl(workUrl)).toBe(workId);
    expect(kakuyomuAdapter.matchUrl(`${workUrl}/episodes/${firstEpisode.id}`)).toBe(workId);
    expect(kakuyomuAdapter.matchUrl('https://ncode.syosetu.com/n1234ab/')).toBeNull();
  });

  it('matches bare 19-digit numeric ids', () => {
    expect(kakuyomuAdapter.matchBareId(workId)).toBe(workId);
    expect(kakuyomuAdapter.matchBareId('n1234ab')).toBeNull();
    expect(kakuyomuAdapter.matchBareId('12345/67890')).toBeNull();
  });

  it('builds expected URLs', () => {
    expect(kakuyomuAdapter.buildNovelUrl(workId)).toBe(workUrl);
    expect(
      kakuyomuAdapter.buildEpisodeUrl(workId, {
        episodeNumber: 1,
        sourceEpisodeId: firstEpisode.id,
      })
    ).toBe(`${workUrl}/episodes/${firstEpisode.id}`);
  });
});

describe('parseWorkPage', () => {
  const workKey = `Work:${workId}`;
  const workHtml = apolloHtml({ ...workState, [workKey]: workEntity });

  it('extracts metadata from the embedded Apollo state', () => {
    expect(parseWorkPage(workHtml, workId)).toMatchObject({
      id: workId,
      title: 'Sample work',
      authorName: 'Sample author',
      summary: 'Sample summary',
      catchphrase: 'Sample tagline',
      publishedAt: firstPublishedAt,
      lastEpisodePublishedAt: lastPublishedAt,
      isCompleted: true,
      publicEpisodeCount: 3,
      totalCharacterCount: 300,
      isAdult: false,
    });
  });

  it.each(['isCruel', 'isViolent', 'isSexual'])('flags works with %s enabled', (flag) => {
    const html = apolloHtml({ ...workState, [workKey]: { ...workEntity, [flag]: true } });

    expect(parseWorkPage(html, workId).isAdult).toBe(true);
  });

  it('follows the TOC references across chapters and assigns sequential ordinals', () => {
    expect(parseWorkPage(workHtml, workId).episodes).toEqual([
      { ...firstEpisode, episodeNumber: 1, chapterTitle: null, publishedAt: firstPublishedAt },
      { ...secondEpisode, episodeNumber: 2, chapterTitle: 'Sample chapter', publishedAt: null },
      {
        ...lastEpisode,
        episodeNumber: 3,
        chapterTitle: 'Sample chapter',
        publishedAt: lastPublishedAt,
      },
    ]);
  });
});

describe('parseEpisodeBody', () => {
  it('extracts title and paragraphs, retains raw markup, and strips readings from normalized text', () => {
    const first = '<p>例：<ruby>漢字<rp>（</rp><rt>かんじ</rt><rp>）</rp></ruby><br>続き</p>';
    const second = '<p>次の段落。</p>';
    const html = `
      <div class="widget-episodeTitle">Sample episode</div>
      <p>Outside the episode body</p>
      <div class="widget-episodeBody">${first}${second}</div>`;

    expect(parseEpisodeBody(html)).toEqual({
      title: 'Sample episode',
      rawHtml: `${first}\n${second}`,
      normalizedText: '例：漢字続き\n次の段落。',
      checksum: createHash('sha256')
        .update('例：漢字（かんじ）続き\n次の段落。')
        .digest('hex')
        .slice(0, 16),
      prefaceText: null,
      afterwordText: null,
    });
  });
});

describe('parseRankingPage', () => {
  it('follows the Apollo ranking order, deduplicates refs, and resolves authors', () => {
    const firstId = '1000000000000000002';
    const secondId = '1000000000000000003';
    const promotedId = '1000000000000000004';
    const html = apolloHtml({
      ROOT_QUERY: {
        'rankedWorks({"first":100,"genre":null,"period":"DAILY","workVariation":"LONG"})': {
          nodes: [firstId, firstId, secondId].map((id) => ({ __ref: `Work:${id}` })),
        },
      },
      [`Work:${promotedId}`]: { id: promotedId, title: 'Promoted' },
      [`Work:${secondId}`]: { id: secondId, title: 'Second', serialStatus: 'RUNNING' },
      [`Work:${firstId}`]: {
        id: firstId,
        title: 'First',
        author,
        serialStatus: 'COMPLETED',
        publicEpisodeCount: 42,
      },
      [author.__ref]: { name: 'sample-account', activityName: 'Sample author' },
    });

    expect(parseRankingPage(html, 50).map(({ id }) => id)).toEqual([firstId, secondId]);
    expect(parseRankingPage(html, 1)).toMatchObject([
      {
        id: firstId,
        title: 'First',
        authorName: 'Sample author',
        totalEpisodes: 42,
        isCompleted: true,
      },
    ]);
  });

  it('reports unexpected markup instead of returning an empty ranking', () => {
    expect(() => parseRankingPage('<main></main>', 20)).toThrow('__NEXT_DATA__');
  });

  it('extracts ordered HTML cards with titles and authors, skipping duplicates before the limit', () => {
    const ranks = Array.from({ length: 25 }, (_, index) => ({
      id: `10000000000000000${99 - index}`,
      title: `Sample work ${index + 1}`,
      authorName: `Sample author ${index + 1}`,
    }));
    const duplicate = { ...ranks[0], title: 'Repeated title' };
    const html = [ranks[0], duplicate, ...ranks.slice(1)]
      .map(
        ({ id, title, authorName }) => `
          <div class="widget-workCard-title">
            <a class="widget-workCard-titleLabel" href="/works/${id}">${title}</a>
            <span class="widget-workCard-authorLabel">${authorName}</span>
          </div>`
      )
      .join('');

    for (const limit of [20, 50]) {
      expect(
        parseRankingPage(html, limit).map(({ id, title, authorName }) => ({
          id,
          title,
          authorName,
        }))
      ).toEqual(ranks.slice(0, limit));
    }
  });
});
