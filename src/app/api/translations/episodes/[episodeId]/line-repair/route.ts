import { NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { isValidUuid } from '@/lib/validation';
import { lineRepairInputSchema } from '@/modules/reader/api/schemas';
import {
  ReaderLineRepairError,
  repairReaderLine,
} from '@/modules/reader/application/repair-reader-line';
import { GlossarySessionActiveError } from '@/modules/translation/application/glossary-session-guard';
import { EpisodeTranslationActiveError } from '@/modules/translation/application/publish-edited-editions';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ episodeId: string }> }
) {
  const { episodeId } = await params;
  const input = lineRepairInputSchema.safeParse(await request.json().catch(() => null));
  if (!isValidUuid(episodeId) || !input.success)
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 });

  try {
    return NextResponse.json(await repairReaderLine(episodeId, input.data));
  } catch (error) {
    if (error instanceof ReaderLineRepairError)
      return NextResponse.json({ error: error.code }, { status: error.status });
    if (
      error instanceof GlossarySessionActiveError ||
      error instanceof EpisodeTranslationActiveError
    )
      return NextResponse.json({ error: 'active_translation' }, { status: 409 });
    return apiError(error, 'Line repair failed');
  }
}
