import * as cheerio from 'cheerio';
import { stripRubyMarkupInPlace } from '../domain/ruby-normalizer';

export interface AlphaPolisBody {
  paragraphs: string[];
  normalizedText: string;
}

// AlphaPolis body fragments use consecutive <br> tags for paragraph breaks
// and a single <br> for a newline within a paragraph.
export function parseAlphaPolisBody(html: string): AlphaPolisBody {
  const $ = cheerio.load(`<div id="root">${html}</div>`);
  const root = $('#root').first();

  stripRubyMarkupInPlace(root);

  const SENTINEL_BR = '\u0001BR\u0001';
  root.find('br').replaceWith(SENTINEL_BR);

  const flat = root.text().replace(/ /g, ' ').trim();

  const blocks = flat.split(new RegExp(`(?:${SENTINEL_BR}){2,}`));
  const paragraphs: string[] = [];

  for (const block of blocks) {
    const text = block
      .split(SENTINEL_BR)
      .map((s) => s.trim())
      .filter(Boolean)
      .join('\n');
    if (text.length > 0) paragraphs.push(text);
  }

  return {
    paragraphs,
    normalizedText: paragraphs.join('\n'),
  };
}
