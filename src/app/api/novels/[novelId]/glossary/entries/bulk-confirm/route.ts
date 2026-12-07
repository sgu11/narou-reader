import { NextRequest, NextResponse } from 'next/server';
import { bulkConfirmGlossaryEntries } from '@/modules/translation/application/glossary-entries';
import { glossaryBulkConfirmSchema } from '@/modules/translation/api/schemas';
import { GlossarySessionActiveError } from '@/modules/translation/application/glossary-session-guard';
import { rateLimit } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { isValidUuid } from '@/lib/validation';

interface RouteContext {
  params: Promise<{ novelId: string }>;
}

export async function POST(req: NextRequest, context: RouteContext) {
  const limited = await rateLimit(
    req,
    { limit: 15, windowSeconds: 60 },
    'glossary-entry-bulk-confirm'
  );
  if (limited) return limited;

  let body: unknown = {};
  const rawText = await req.text();
  if (rawText.trim()) {
    try {
      body = JSON.parse(rawText);
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
  }

  const parsed = glossaryBulkConfirmSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid bulk-confirm payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const { novelId } = await context.params;
    if (!isValidUuid(novelId)) {
      return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
    }
    const result = await bulkConfirmGlossaryEntries(novelId, parsed.data);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof GlossarySessionActiveError) {
      return NextResponse.json(
        {
          error: 'Confirmed glossary changes are unavailable while a translation session is active',
        },
        { status: 409, headers: { 'Retry-After': String(Math.ceil(err.delayMs / 1000)) } }
      );
    }
    logger.error('Failed to bulk confirm glossary entries', {
      err: err instanceof Error ? err.message : String(err),
      route: 'POST /api/novels/:novelId/glossary/entries/bulk-confirm',
    });
    return NextResponse.json({ error: 'Failed to bulk confirm glossary entries' }, { status: 500 });
  }
}
