import * as cheerio from 'cheerio';
import { createHash } from 'crypto';
import { buildNovelUrl, buildEpisodeUrl } from '../domain/ncode';
import { extractNormalizedParagraphText } from '../domain/ruby-normalizer';

const USER_AGENT = 'ShosetuReader/0.1';

export interface ScraperConfig {
  novelBaseUrl?: (ncode: string) => string;
  buildEpisodeUrl?: (ncode: string, episodeNumber: number) => string;
  cookieHeader?: string;
}

function resolveConfig(config?: ScraperConfig) {
  return {
    novelBaseUrl: config?.novelBaseUrl ?? buildNovelUrl,
    buildEpisodeUrl: config?.buildEpisodeUrl ?? buildEpisodeUrl,
    cookieHeader: config?.cookieHeader,
  };
}

export interface TocEntry {
  episodeNumber: number;
  title: string;
  sourceUrl: string;
}

export interface EpisodeContent {
  title: string;
  rawHtml: string;
  normalizedText: string;
  checksum: string;
  prefaceText: string | null;
  afterwordText: string | null;
}

/** Fetches every TOC page before returning the complete episode list. */
export async function fetchEpisodeList(ncode: string, config?: ScraperConfig): Promise<TocEntry[]> {
  const cfg = resolveConfig(config);
  const allEntries: TocEntry[] = [];
  let page = 1;

  while (true) {
    const baseUrl = cfg.novelBaseUrl(ncode);
    const url = page === 1 ? baseUrl : `${baseUrl}?p=${page}`;
    const html = await fetchPage(url, cfg.cookieHeader);
    const entries = parseToc(html, (ep) => cfg.buildEpisodeUrl(ncode, ep));

    if (entries.length === 0) break;
    allEntries.push(...entries);

    const lastPage = parseLastPage(html);
    if (page >= lastPage) break;
    page++;
  }

  return allEntries;
}

export async function fetchEpisodeContent(
  ncode: string,
  episodeNumber: number,
  config?: ScraperConfig
): Promise<EpisodeContent> {
  const cfg = resolveConfig(config);
  const url = cfg.buildEpisodeUrl(ncode, episodeNumber);
  const html = await fetchPage(url, cfg.cookieHeader);
  return parseEpisodePage(html);
}

async function fetchPage(url: string, cookieHeader?: string): Promise<string> {
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT };
  if (cookieHeader) headers.Cookie = cookieHeader;

  const res = await fetch(url, {
    signal: AbortSignal.timeout(20_000),
    headers,
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }

  return res.text();
}

function parseLastPage(html: string): number {
  const $ = cheerio.load(html);
  const lastLink = $('a.c-pager__item--last').first().attr('href');
  if (!lastLink) return 1;
  const match = lastLink.match(/[?&]p=(\d+)/);
  return match ? parseInt(match[1], 10) : 1;
}

export function parseToc(html: string, buildEpUrl: (episodeNumber: number) => string): TocEntry[] {
  const $ = cheerio.load(html);
  const entries: TocEntry[] = [];

  $('a.p-eplist__subtitle').each((_i, el) => {
    const href = $(el).attr('href') ?? '';
    const match = href.match(/\/(\d+)\/?\s*$/);
    if (!match) return;

    const episodeNumber = parseInt(match[1], 10);
    const title = $(el).text().trim();

    entries.push({
      episodeNumber,
      title,
      sourceUrl: buildEpUrl(episodeNumber),
    });
  });

  return entries;
}

export function parseEpisodePage(html: string): EpisodeContent {
  const $ = cheerio.load(html);

  const title = $('h1.p-novel__title').first().text().trim();

  const preface = $('.p-novel__text--preface').first().find('p');

  const body = $('.p-novel__text')
    .not('.p-novel__text--preface')
    .not('.p-novel__text--afterword')
    .first()
    .find('p');

  const afterword = $('.p-novel__text--afterword').first().find('p');

  const sourceTextWithRubyForChecksum = [preface, body, afterword]
    .map((section) =>
      section
        .map((_i, el) => $(el).text())
        .get()
        .join('\n')
    )
    .filter(Boolean)
    .join('\n---\n');

  const checksum = createHash('sha256')
    .update(sourceTextWithRubyForChecksum)
    .digest('hex')
    .slice(0, 16);
  const normalize = (section: typeof body) =>
    section
      .map((_i, el) => extractNormalizedParagraphText($, el))
      .get()
      .join('\n');

  return {
    title: title || '',
    rawHtml: body
      .map((_i, el) => $.html(el))
      .get()
      .join('\n'),
    normalizedText: normalize(body),
    checksum,
    prefaceText: preface.length > 0 ? normalize(preface) : null,
    afterwordText: afterword.length > 0 ? normalize(afterword) : null,
  };
}
