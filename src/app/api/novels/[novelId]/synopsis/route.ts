import { type NextRequest, NextResponse } from 'next/server';
import { isValidUuid } from '@/lib/validation';
import { rateLimit } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { getNovelById } from '@/modules/catalog/application/get-novel';
import { translateNovelMetadata } from '@/modules/catalog/application/translate-novel-metadata';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ novelId: string }> }
) {
  const limited = await rateLimit(
    request,
    { limit: 12, windowSeconds: 60 },
    'translate-novel-synopsis'
  );
  if (limited) return limited;
  const { novelId } = await params;
  if (!isValidUuid(novelId))
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  try {
    const novel = await getNovelById(novelId);
    if (!novel) return NextResponse.json({ error: 'Novel not found' }, { status: 404 });
    if (novel.summaryKo?.trim() || !novel.summaryJa?.trim()) {
      return NextResponse.json({ summaryKo: novel.summaryKo, titleKo: novel.titleKo });
    }
    await translateNovelMetadata(novelId);
    const translated = await getNovelById(novelId);
    if (translated?.summaryKo?.trim()) {
      return NextResponse.json({ summaryKo: translated.summaryKo, titleKo: translated.titleKo });
    }
  } catch (error) {
    logger.warn('Could not translate novel synopsis', {
      novelId,
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
  return NextResponse.json({ error: 'Synopsis translation unavailable' }, { status: 502 });
}
