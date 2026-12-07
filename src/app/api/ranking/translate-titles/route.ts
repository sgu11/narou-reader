import { NextRequest, NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import {
  MAX_RANKING_TITLE_LENGTH,
  MAX_RANKING_TITLES_PER_REQUEST,
} from '@/modules/catalog/domain/ranking-title-limits';
import { translateTexts } from '@/lib/translate-cache';

const RATE_LIMIT_CONFIG = { limit: 10, windowSeconds: 60 };

export async function POST(req: NextRequest) {
  const limited = await rateLimit(req, RATE_LIMIT_CONFIG, 'ranking-translate');
  if (limited) return limited;

  let body: { titles?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  try {
    const titles = body.titles;

    if (!Array.isArray(titles) || titles.length === 0) {
      return NextResponse.json({ error: 'titles array required' }, { status: 400 });
    }

    if (titles.length > MAX_RANKING_TITLES_PER_REQUEST) {
      return NextResponse.json(
        { error: `Max ${MAX_RANKING_TITLES_PER_REQUEST} titles` },
        { status: 400 }
      );
    }

    if (
      titles.some(
        (t) => typeof t !== 'string' || t.length === 0 || t.length > MAX_RANKING_TITLE_LENGTH
      )
    ) {
      return NextResponse.json(
        {
          error: `Each title must be a non-empty string of at most ${MAX_RANKING_TITLE_LENGTH} characters`,
        },
        { status: 400 }
      );
    }

    const cache = await translateTexts(titles);
    const result = titles.map((t) => cache.get(t) ?? t);

    return NextResponse.json({ translations: result });
  } catch (err) {
    logger.error('Title translation error', {
      err: err instanceof Error ? err.message : String(err),
      route: 'POST /api/ranking/translate-titles',
    });
    return NextResponse.json({ error: 'Translation failed' }, { status: 500 });
  }
}
