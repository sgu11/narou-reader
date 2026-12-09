const talesOrigin = 'https://tales.note.com';
const workPath = /^\/([a-z\d_-]{1,64}\/w[a-z\d]{6,32})(?:\/episodes\/(e[a-z\d]{6,32}))?\/?$/i;

export function parseTalesPath(path: string) {
  const match = path.match(workPath);
  return match ? { id: match[1], episodeId: match[2] ?? null } : null;
}

export function matchTalesUrl(input: string) {
  try {
    const url = new URL(input);
    const allowedProtocol = url.protocol === 'https:' || url.protocol === 'http:';
    return allowedProtocol &&
      url.host === new URL(talesOrigin).host &&
      !url.username &&
      !url.password
      ? (parseTalesPath(url.pathname)?.id ?? null)
      : null;
  } catch {
    return null;
  }
}

export function matchTalesId(input: string) {
  const match = parseTalesPath(`/${input}`);
  return match?.id === input ? match.id : null;
}

export function buildTalesWorkUrl(id: string) {
  if (!matchTalesId(id)) throw new Error('Invalid Tales work ID');
  return `${talesOrigin}/${id}`;
}

export const talesRankingUrl = `${talesOrigin}/graphql`;
