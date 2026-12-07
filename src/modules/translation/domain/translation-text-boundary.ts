export const TRANSLATION_CHUNK_POLICY_VERSION = 'exact-separators-safe-unicode-v5';

/** A UTF-16 offset may point between a supplementary character's two units. */
export function codePointBoundaryBefore(text: string, offset: number): number {
  const preceding = text.charCodeAt(offset - 1);
  const following = text.charCodeAt(offset);
  const splitsPair =
    preceding >= 0xd800 && preceding <= 0xdbff && following >= 0xdc00 && following <= 0xdfff;
  return splitsPair ? offset - 1 : offset;
}

const SENTENCE_END_CHARS = new Set(['。', '！', '？', '!', '?', '」', '』']);

export function sliceTranslationTail(text: string, maxChars = 500): string {
  if (text.length <= maxChars) return text;

  const minWindow = Math.max(1, Math.floor(maxChars * 0.6));
  const maxWindow = Math.min(text.length, Math.ceil(maxChars * 1.4));
  const earliestStart = Math.max(0, text.length - maxWindow);
  const latestStart = Math.max(0, text.length - minWindow);
  const targetStart = Math.max(0, text.length - maxChars);

  let bestNewlineStart: number | null = null;
  let bestNewlineDistance = Infinity;
  let bestSentenceStart: number | null = null;
  let bestSentenceDistance = Infinity;

  for (let i = earliestStart; i < latestStart; i += 1) {
    const ch = text[i];
    const candidateStart = i + 1;
    if (candidateStart > latestStart || candidateStart >= text.length) continue;
    const distance = Math.abs(candidateStart - targetStart);
    if (ch === '\n') {
      if (distance < bestNewlineDistance) {
        bestNewlineDistance = distance;
        bestNewlineStart = candidateStart;
      }
    } else if (SENTENCE_END_CHARS.has(ch)) {
      if (distance < bestSentenceDistance) {
        bestSentenceDistance = distance;
        bestSentenceStart = candidateStart;
      }
    }
  }

  const chosen = bestNewlineStart ?? bestSentenceStart ?? targetStart;
  const wholeCharacterStart =
    codePointBoundaryBefore(text, chosen) === chosen ? chosen : chosen + 1;
  return text.slice(wholeCharacterStart);
}
