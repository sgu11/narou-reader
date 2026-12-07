import * as cheerio from 'cheerio';

type CheerioSelectorArg = Parameters<cheerio.CheerioAPI>[0];
type CheerioSelection = ReturnType<cheerio.CheerioAPI>;

export interface RubyReading {
  base: string;
  reading: string;
}

/** Syosetu, Nocturne and Kakuyomu encode emphasis dots as ruby readings in <rt>. */
const EMPHASIS_DOT_ONLY = /^[\s・･﹅﹆●○◦◎◉•‣․‧ヽヾゝゞ、。·]+$/u;
const KANA_ONLY = /^[\u3040-\u309F\u30A0-\u30FFー・\s]+$/u;

export function isEmphasisDotReading(reading: string): boolean {
  const trimmed = reading.trim();
  return trimmed.length === 0 || EMPHASIS_DOT_ONLY.test(trimmed);
}

/** Retains base text and surrounding markup when removing ruby readings. */
export function stripRubyMarkupInPlace(root: CheerioSelection): void {
  root.find('rt, rp').remove();
}

export function extractNormalizedParagraphText(
  $: cheerio.CheerioAPI,
  el: CheerioSelectorArg
): string {
  const clone = $(el).clone();
  stripRubyMarkupInPlace(clone);
  return clone.text();
}

export function extractRubyEmphasis(
  rawHtml: string | null,
  sourceText: string | null
): Record<string, Array<{ start: number; end: number }>> | undefined {
  if (!rawHtml?.includes('<ruby') || !sourceText) return;

  const $ = cheerio.load(rawHtml);
  const rangesByLine: Record<string, Array<{ start: number; end: number }>> = {};
  const projectedLines: string[] = [];

  for (const paragraph of $('p').toArray()) {
    let line = '';
    let ranges: Array<{ start: number; end: number }> = [];

    const walk = (node: CheerioSelection[number]) => {
      if (node.type === 'text') {
        const parts = node.data.replace(/\r\n?/g, '\n').split('\n');
        line += parts[0];
        for (const part of parts.slice(1)) {
          finishLine();
          line = part;
        }
        return;
      }
      if (!('children' in node && 'name' in node) || node.name === 'rt' || node.name === 'rp') {
        return;
      }

      const reading = node.name === 'ruby' ? $(node).children('rt') : null;
      const dots = reading?.text().trim();
      const mark = reading?.length === 1 && dots && isEmphasisDotReading(dots) ? reading[0] : null;
      const startLine = projectedLines.length;
      const start = line.length;
      for (const child of node.children) {
        if (child === mark && startLine === projectedLines.length && start < line.length) {
          const previous = ranges.at(-1);
          if (previous?.end === start) previous.end = line.length;
          else if (!previous || previous.end <= start) ranges.push({ start, end: line.length });
        }
        walk(child);
      }
    };

    function finishLine() {
      if (ranges.length > 0) rangesByLine[projectedLines.length] = ranges;
      projectedLines.push(line);
      ranges = [];
    }

    for (const child of paragraph.children) walk(child);
    finishLine();
  }

  if (
    Object.keys(rangesByLine).length > 0 &&
    projectedLines.join('\n') === sourceText.replace(/\r\n?/g, '\n')
  ) {
    return rangesByLine;
  }
}

export function extractEmphasisPhrasesFromHtml(
  rawHtml: string | null,
  sourceText: string | null,
  maxPhrases = 25
): string[] {
  if (!sourceText || maxPhrases <= 0) return [];
  const rangesByLine = extractRubyEmphasis(rawHtml, sourceText);
  if (!rangesByLine) return [];

  const lines = sourceText.split(/\r\n?|\n/u);
  const phrases = new Set<string>();
  for (const [lineIndex, ranges] of Object.entries(rangesByLine)) {
    const line = lines[Number(lineIndex)];
    for (const { start, end } of ranges) {
      const phrase = line.slice(start, end).trim();
      if (phrase) phrases.add(phrase);
      if (phrases.size >= maxPhrases) return [...phrases];
    }
  }
  return [...phrases];
}

/** Excludes emphasis dots and deduplicates base/reading pairs in source order. */
export function extractRubyReadingsFromHtml(
  rawHtml: string | null | undefined,
  maxPairs = 30
): RubyReading[] {
  if (!rawHtml || !rawHtml.includes('<ruby')) return [];

  const $ = cheerio.load(`<div id="ruby-root">${rawHtml}</div>`);
  const results: RubyReading[] = [];
  const seen = new Set<string>();

  const record = (rawBase: string, rawReading: string) => {
    if (results.length >= maxPairs) return;
    const base = rawBase.replace(/\s+/g, '').trim();
    const reading = rawReading.replace(/\s+/g, '').trim();
    if (!base || !reading) return;
    if (isEmphasisDotReading(reading)) return;
    if (base === reading) return;
    if (base.length === 1 && KANA_ONLY.test(base) && KANA_ONLY.test(reading)) return;

    const key = `${base}\0${reading}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ base, reading });
  };

  $('#ruby-root ruby').each((_i, rubyEl) => {
    if (results.length >= maxPairs) return false;
    const $ruby = $(rubyEl).clone();
    $ruby.find('rp').remove();

    const rbs = $ruby.children('rb');
    const rts = $ruby.children('rt');

    if (rbs.length > 0 && rbs.length === rts.length) {
      for (let idx = 0; idx < rbs.length; idx += 1) {
        record($(rbs[idx]).text(), $(rts[idx]).text());
      }
      return;
    }

    let currentBase = '';
    for (const child of $ruby.contents().toArray()) {
      if (child.type === 'tag' && child.name === 'rt') {
        record(currentBase, $(child).text());
        currentBase = '';
      } else if (child.type === 'tag' && child.name === 'rp') {
        continue;
      } else {
        currentBase += $(child).text();
      }
    }
  });

  return results;
}
