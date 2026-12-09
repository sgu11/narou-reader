import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const dynamic = 'force-dynamic';

const assetExtension =
  /\.(?:m?js|cjs|css|map|avif|gif|ico|jpe?g|png|svg|webp|woff2?|ttf|eot|otf|json|webmanifest|wasm|txt|html)$/i;

export async function GET(_request: Request, { params }: { params: Promise<{ path?: string[] }> }) {
  const { path } = await params;
  if (assetExtension.test(path?.at(-1) ?? '')) {
    return new Response('Not found', { status: 404 });
  }

  try {
    const html = await readFile(join(process.cwd(), 'public', 'v2', 'index.html'), 'utf8');
    return new Response(html, {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' },
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return new Response('Narou Reader v2 is not built. Run pnpm v2:build and retry.', {
      status: 503,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
}
