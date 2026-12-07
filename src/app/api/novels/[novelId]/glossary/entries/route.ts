import { NextRequest, NextResponse } from 'next/server';
import {
  listGlossaryEntries,
  createGlossaryEntry,
} from '@/modules/translation/application/glossary-entries';
import { manualGlossaryEntrySchema } from './manual-entry-schema';
import { rateLimit } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { isValidUuid } from '@/lib/validation';
import { GlossarySessionActiveError } from '@/modules/translation/application/glossary-session-guard';

interface RouteContext {
  params: Promise<{ novelId: string }>;
}

export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const { novelId } = await context.params;
    if (!isValidUuid(novelId)) {
      return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
    }
    const status = req.nextUrl.searchParams.get('status') ?? undefined;
    const entries = await listGlossaryEntries(novelId, status);
    return NextResponse.json({ entries });
  } catch (err) {
    logger.error('Failed to list glossary entries', {
      err: err instanceof Error ? err.message : String(err),
      route: 'GET /api/novels/:novelId/glossary/entries',
    });
    return NextResponse.json({ error: 'Failed to list glossary entries' }, { status: 500 });
  }
}

export async function POST(req: NextRequest, context: RouteContext) {
  const limited = await rateLimit(req, { limit: 30, windowSeconds: 60 }, 'glossary-entry-create');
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
    const parsed = manualGlossaryEntrySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid entry', details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    const entry = await createGlossaryEntry(novelId, parsed.data);
    if (!entry) {
      return NextResponse.json({ error: 'Entry already exists' }, { status: 409 });
    }
    return NextResponse.json({ entry }, { status: 201 });
  } catch (err) {
    if (err instanceof GlossarySessionActiveError) {
      return NextResponse.json(
        {
          error: 'Confirmed glossary changes are unavailable while a translation session is active',
        },
        { status: 409, headers: { 'Retry-After': String(Math.ceil(err.delayMs / 1000)) } }
      );
    }
    logger.error('Failed to create glossary entry', {
      err: err instanceof Error ? err.message : String(err),
      route: 'POST /api/novels/:novelId/glossary/entries',
    });
    return NextResponse.json({ error: 'Failed to create glossary entry' }, { status: 500 });
  }
}
