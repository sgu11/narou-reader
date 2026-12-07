import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import { GlossarySessionActiveError } from '@/modules/translation/application/glossary-session-guard';
import { EpisodeTranslationActiveError } from '@/modules/translation/application/publish-edited-editions';
import { SemanticAuditError } from '@/modules/translation/application/semantic-audit';
import {
  applySemanticAuditSchema,
  applySemanticAuditSuggestions,
} from '@/modules/translation/application/semantic-audit-jobs';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ episodeId: string }> }
) {
  const { episodeId } = await params;
  if (!isValidUuid(episodeId))
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  const limited = await rateLimit(
    request,
    { limit: 12, windowSeconds: 60 },
    'semantic-audit-apply'
  );
  if (limited) return limited;
  const input = applySemanticAuditSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  try {
    return NextResponse.json(
      await applySemanticAuditSuggestions(episodeId.toLowerCase(), input.data)
    );
  } catch (error) {
    if (error instanceof SemanticAuditError)
      return NextResponse.json({ error: error.code }, { status: error.status });
    if (
      error instanceof GlossarySessionActiveError ||
      error instanceof EpisodeTranslationActiveError
    )
      return NextResponse.json({ error: 'active_translation' }, { status: 409 });
    return apiError(error, 'Applying semantic audit suggestions failed');
  }
}
