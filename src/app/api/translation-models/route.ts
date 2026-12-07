import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { rateLimit } from '@/lib/rate-limit';
import { getTranslationModelCatalog } from '@/modules/translation/infra/model-catalog';
import { env } from '@/lib/env';

const RATE_LIMIT = { limit: 10, windowSeconds: 60 };

export async function GET(req: NextRequest) {
  const limited = await rateLimit(req, RATE_LIMIT, 'translation-models');
  if (limited) return limited;

  const provider = env.TRANSLATION_PROVIDER;
  const requested = req.nextUrl.searchParams.get('provider');
  if (requested !== null && requested !== provider) {
    return NextResponse.json(
      { error: `Only ${provider} is available on this instance` },
      { status: 400 }
    );
  }

  try {
    const models = await getTranslationModelCatalog(provider);
    return NextResponse.json(
      { provider, models },
      {
        headers: {
          'Cache-Control': 'no-store',
        },
      }
    );
  } catch (err) {
    logger.error('Failed to fetch translation models', {
      provider,
      error: err instanceof Error ? err.message : 'Unknown error',
    });
    return NextResponse.json({ error: 'Failed to fetch models' }, { status: 500 });
  }
}
