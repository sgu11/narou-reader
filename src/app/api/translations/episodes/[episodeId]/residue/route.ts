import { NextRequest, NextResponse } from 'next/server';
import { isValidUuid } from '@/lib/validation';
import { apiError } from '@/lib/api-error';
import { rateLimit } from '@/lib/rate-limit';
import {
  getResidueEdition,
  ResidueConflict,
} from '@/modules/translation/application/residue-edition';
import { requestTranslation } from '@/modules/translation/application/request-translation';
import { getTranslationAttempt } from '@/modules/translation/application/get-translation-attempt';

interface Context {
  params: Promise<{ episodeId: string }>;
}

export async function GET(req: NextRequest, { params }: Context) {
  const { episodeId } = await params;
  const id = req.nextUrl.searchParams.get('translationId');
  if (!isValidUuid(episodeId) || (id !== null && !isValidUuid(id)))
    return NextResponse.json({ error: 'Invalid ID' }, { status: 400 });
  const edition = await getResidueEdition(episodeId, id ?? undefined);
  if (!edition) return NextResponse.json({ error: 'Translation not found' }, { status: 404 });
  return NextResponse.json({
    translationId: edition.translationId,
    snapshot: edition.reference.digest,
    ...edition.report,
  });
}

export async function POST(req: NextRequest, { params }: Context) {
  const limited = await rateLimit(req, { limit: 10, windowSeconds: 60 }, 'translate');
  if (limited) return limited;
  const { episodeId } = await params;
  const body = await req.json().catch(() => null);
  if (
    !isValidUuid(episodeId) ||
    typeof body?.translationId !== 'string' ||
    !isValidUuid(body.translationId) ||
    typeof body?.snapshot !== 'string' ||
    !/^[0-9a-f]{64}$/.test(body.snapshot)
  )
    return NextResponse.json({ error: 'Invalid ID' }, { status: 400 });
  try {
    const edition = await getResidueEdition(episodeId, body.translationId);
    if (!edition) return NextResponse.json({ error: 'Translation not found' }, { status: 404 });
    if (body.snapshot !== edition.reference.digest)
      return NextResponse.json({ error: 'source_changed' }, { status: 409 });
    if (!edition.report.repairable)
      return NextResponse.json({ error: edition.report.reason }, { status: 409 });
    const result = await requestTranslation(
      episodeId,
      undefined,
      undefined,
      edition.translationId,
      undefined,
      false,
      edition.reference
    );
    if (result.status === 'failed')
      return NextResponse.json({ error: 'repair_rejected' }, { status: 422 });
    const attempt = await getTranslationAttempt(episodeId, result.translationId);
    return NextResponse.json(
      { ...result, ...(attempt ? { modelName: attempt.modelName } : {}) },
      { status: 202 }
    );
  } catch (error) {
    if (error instanceof ResidueConflict)
      return NextResponse.json({ error: 'source_changed' }, { status: 409 });
    return apiError(error, 'Translation repair request failed');
  }
}
