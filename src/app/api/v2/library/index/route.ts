import { createHash } from 'node:crypto';
import { getLibraryIndex } from '@/modules/v2/application/get-library-index';

export async function GET(request: Request) {
  const index = await getLibraryIndex();
  const digest = createHash('sha256').update(JSON.stringify(index)).digest('base64url');
  const opaqueTag = `"${digest}"`;
  const headers = {
    ETag: `W/${opaqueTag}`,
    'Cache-Control': 'private, no-cache',
    Vary: 'Cookie',
  };
  const condition = request.headers.get('if-none-match');
  const tags = condition?.match(/"[^"]*"/g);
  if (condition?.trim() === '*' || tags?.includes(opaqueTag)) {
    return new Response(null, { status: 304, headers });
  }

  return Response.json({ ...index, generatedAt: new Date().toISOString() }, { headers });
}
