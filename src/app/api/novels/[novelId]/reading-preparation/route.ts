import { type NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import {
  episodeCursorSchema,
  readingPreparationInputSchema,
} from '@/modules/translation/api/reading-preparation-schema';
import {
  getReadingPreparation,
  previewReadingPreparation,
  startReadingPreparation,
} from '@/modules/translation/application/reading-preparation';
import { ActiveTranslationSessionError } from '@/modules/translation/application/translation-sessions';

type Context = { params: Promise<{ novelId: string }> };

export async function GET(request: Request, { params }: Context) {
  const { novelId } = await params;
  const after = episodeCursorSchema.safeParse(
    Number(new URL(request.url).searchParams.get('after') ?? 0)
  );
  if (!isValidUuid(novelId) || !after.success)
    return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  const result = await getReadingPreparation(novelId, after.data);
  return result
    ? NextResponse.json(result)
    : NextResponse.json({ error: 'Novel not found' }, { status: 404 });
}

export async function POST(request: NextRequest, { params }: Context) {
  const limited = await rateLimit(request, { limit: 15, windowSeconds: 60 }, 'reading-preparation');
  if (limited) return limited;
  const { novelId } = await params;
  const parsed = readingPreparationInputSchema.safeParse(await request.json().catch(() => null));
  if (!isValidUuid(novelId) || !parsed.success)
    return NextResponse.json({ error: 'Invalid input' }, { status: 400 });

  try {
    const { intent, ...window } = parsed.data;
    const current = await getReadingPreparation(novelId, window.after);
    if (!current) return NextResponse.json({ error: 'Novel not found' }, { status: 404 });
    if (intent === 'preview')
      return NextResponse.json(await previewReadingPreparation(novelId, window));
    return NextResponse.json(await startReadingPreparation(novelId, window));
  } catch (error) {
    if (error instanceof ActiveTranslationSessionError) {
      return NextResponse.json({ code: 'active_session' }, { status: 409 });
    }
    logger.warn('Could not prepare reading', {
      novelId,
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return NextResponse.json({ code: 'preparation_failed' }, { status: 502 });
  }
}
