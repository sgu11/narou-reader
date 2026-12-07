import { NextRequest, NextResponse } from 'next/server';
import {
  updateGlossaryEntry,
  deleteGlossaryEntry,
} from '@/modules/translation/application/glossary-entries';
import { manualGlossaryEntrySchema } from '../manual-entry-schema';
import { rateLimit } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { isValidUuid } from '@/lib/validation';
import { GlossarySessionActiveError } from '@/modules/translation/application/glossary-session-guard';

const manualGlossaryEntryUpdateSchema = manualGlossaryEntrySchema.partial();

interface RouteContext {
  params: Promise<{ novelId: string; entryId: string }>;
}

export async function PUT(req: NextRequest, context: RouteContext) {
  const limited = await rateLimit(req, { limit: 30, windowSeconds: 60 }, 'glossary-entry-update');
  if (limited) return limited;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = manualGlossaryEntryUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid entry', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const { novelId, entryId } = await context.params;
    if (!isValidUuid(novelId) || !isValidUuid(entryId)) {
      return NextResponse.json({ error: 'Invalid ID' }, { status: 400 });
    }
    const entry = await updateGlossaryEntry(entryId, novelId, parsed.data);
    if (!entry) {
      return NextResponse.json({ error: 'Entry not found' }, { status: 404 });
    }
    return NextResponse.json({ entry });
  } catch (err) {
    if (err instanceof GlossarySessionActiveError) {
      return NextResponse.json(
        {
          error: 'Confirmed glossary changes are unavailable while a translation session is active',
        },
        { status: 409, headers: { 'Retry-After': String(Math.ceil(err.delayMs / 1000)) } }
      );
    }
    logger.error('Failed to update glossary entry', {
      err: err instanceof Error ? err.message : String(err),
      route: 'PUT /api/novels/:novelId/glossary/entries/:entryId',
    });
    return NextResponse.json({ error: 'Failed to update glossary entry' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const limited = await rateLimit(req, { limit: 30, windowSeconds: 60 }, 'glossary-entry-delete');
  if (limited) return limited;

  try {
    const { novelId, entryId } = await context.params;
    if (!isValidUuid(novelId) || !isValidUuid(entryId)) {
      return NextResponse.json({ error: 'Invalid ID' }, { status: 400 });
    }
    const deleted = await deleteGlossaryEntry(entryId, novelId);
    if (!deleted) {
      return NextResponse.json({ error: 'Entry not found' }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof GlossarySessionActiveError) {
      return NextResponse.json(
        {
          error: 'Confirmed glossary changes are unavailable while a translation session is active',
        },
        { status: 409, headers: { 'Retry-After': String(Math.ceil(err.delayMs / 1000)) } }
      );
    }
    logger.error('Failed to delete glossary entry', {
      err: err instanceof Error ? err.message : String(err),
      route: 'DELETE /api/novels/:novelId/glossary/entries/:entryId',
    });
    return NextResponse.json({ error: 'Failed to delete glossary entry' }, { status: 500 });
  }
}
