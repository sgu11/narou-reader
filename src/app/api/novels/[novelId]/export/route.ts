import { NextRequest } from 'next/server';
import { isValidUuid } from '@/lib/validation';
import { rateLimit } from '@/lib/rate-limit';
import { apiError } from '@/lib/api-error';
import {
  buildEpub,
  NoExportableChaptersError,
  type ExportLang,
} from '@/modules/export/application/build-epub';

const RATE_LIMIT = { limit: 3, windowSeconds: 60 };
const ALLOWED_LANG: ExportLang[] = ['ko', 'ja', 'both'];

export async function GET(req: NextRequest, { params }: { params: Promise<{ novelId: string }> }) {
  const limited = await rateLimit(req, RATE_LIMIT, 'epub-export');
  if (limited) return limited;

  const { novelId } = await params;
  if (!isValidUuid(novelId)) {
    return new Response('Invalid novel ID', { status: 400 });
  }

  const search = req.nextUrl.searchParams;
  const langRaw = search.get('lang') ?? 'ko';
  if (!(ALLOWED_LANG as string[]).includes(langRaw)) {
    return new Response('Invalid lang', { status: 400 });
  }
  const lang = langRaw as ExportLang;
  const modelName = search.get('model') ?? undefined;
  const fromRaw = search.get('from');
  const toRaw = search.get('to');
  const from = fromRaw ? Number(fromRaw) : undefined;
  const to = toRaw ? Number(toRaw) : undefined;
  const isRangeValid = (v: number | undefined) =>
    v === undefined || (Number.isInteger(v) && v >= 1);
  if (!isRangeValid(from)) {
    return new Response('Invalid from', { status: 400 });
  }
  if (!isRangeValid(to)) {
    return new Response('Invalid to', { status: 400 });
  }
  if (from !== undefined && to !== undefined && from > to) {
    return new Response('from must not exceed to', { status: 400 });
  }

  try {
    const { stream, filename } = await buildEpub({
      novelId,
      lang,
      modelName,
      from,
      to,
    });
    return new Response(stream, {
      headers: {
        'Content-Type': 'application/epub+zip',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}"`,
      },
    });
  } catch (err) {
    if (err instanceof NoExportableChaptersError) {
      return new Response(err.message, { status: 409 });
    }
    return apiError(err, 'Export failed');
  }
}
