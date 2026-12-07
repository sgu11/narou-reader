export function parseLimitParam(raw: string | null, fallback: number, max: number): number {
  const n = Number(raw ?? fallback);
  if (!Number.isInteger(n) || n < 1) return fallback;
  return Math.min(n, max);
}

export function parseOffsetParam(raw: string | null): number {
  const n = Number(raw ?? 0);
  if (!Number.isSafeInteger(n) || n < 0) return 0;
  return n;
}
