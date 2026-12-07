import { NextRequest, NextResponse } from 'next/server';
import { isValidUuid } from '@/lib/validation';
import {
  parseResidueCursor,
  scanNovelResidue,
} from '@/modules/translation/application/scan-novel-residue';

export async function GET(req: NextRequest, { params }: { params: Promise<{ novelId: string }> }) {
  const { novelId } = await params;
  const cursor = req.nextUrl.searchParams.get('after');
  const after = cursor === null ? null : parseResidueCursor(cursor);
  if (!isValidUuid(novelId) || (cursor !== null && !after))
    return NextResponse.json({ error: 'Invalid novel ID or cursor' }, { status: 400 });
  return NextResponse.json(await scanNovelResidue(novelId, after), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
