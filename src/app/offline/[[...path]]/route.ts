import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getLocale } from '@/lib/i18n';
import { GUEST_OFFLINE_PROFILE_KEY } from '@/lib/offline/profile';
import { resolveActiveProfileContext } from '@/modules/identity/application/profiles';

export async function GET(_request: Request, { params }: { params: Promise<{ path?: string[] }> }) {
  const segments = (await params).path ?? [];
  if (
    segments.length &&
    (segments.length !== 2 ||
      !['novels', 'reader'].includes(segments[0]) ||
      !/^[a-zA-Z0-9_-]+$/.test(segments[1]))
  ) {
    return new Response(null, { status: 404 });
  }
  const [template, profile, locale] = await Promise.all([
    readFile(join(process.cwd(), 'public', 'offline-shell.html'), 'utf8'),
    resolveActiveProfileContext(),
    getLocale(),
  ]);
  const key = profile?.userId ?? GUEST_OFFLINE_PROFILE_KEY;
  return new Response(
    template.replace(
      'data-offline-profile=""',
      `data-offline-profile="${key}" data-locale="${locale}" data-register="${process.env.NODE_ENV === 'production'}"`
    ),
    {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store' },
    }
  );
}
