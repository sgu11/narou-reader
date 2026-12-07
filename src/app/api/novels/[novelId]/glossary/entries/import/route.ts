import { NextRequest, NextResponse } from 'next/server';
import { importGlossaryEntries } from '@/modules/translation/application/glossary-entries';
import { glossaryImportInputSchema } from '@/modules/translation/api/schemas';
import { rateLimit } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { isValidUuid } from '@/lib/validation';
import { GlossarySessionActiveError } from '@/modules/translation/application/glossary-session-guard';

interface RouteContext {
  params: Promise<{ novelId: string }>;
}

export async function POST(req: NextRequest, context: RouteContext) {
  const limited = await rateLimit(req, { limit: 10, windowSeconds: 60 }, 'glossary-entry-import');
  if (limited) return limited;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  try {
    const { novelId } = await context.params;
    if (!isValidUuid(novelId)) {
      return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
    }
    const parsed = glossaryImportInputSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid entries', details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    const result = await importGlossaryEntries(novelId, parsed.data.entries);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof GlossarySessionActiveError) {
      return NextResponse.json(
        { error: 'Glossary import is deferred until the active translation session finishes' },
        { status: 409, headers: { 'Retry-After': String(Math.ceil(err.delayMs / 1000)) } }
      );
    }
    logger.error('Failed to import glossary entries', {
      err: err instanceof Error ? err.message : String(err),
      route: 'POST /api/novels/:novelId/glossary/entries/import',
    });
    return NextResponse.json({ error: 'Failed to import glossary entries' }, { status: 500 });
  }
}
