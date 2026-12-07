import { splitTranslationLines } from '@/modules/translation/domain/line-structure';

type Paragraph = {
  text: string;
  index: number;
  length: number;
  blankBefore: boolean;
  blankAfter: boolean;
  dialogue: boolean;
  punctuation: string;
  numbers: string;
};

function describeParagraph(
  text: string,
  index: number,
  blankBefore = false,
  blankAfter = false
): Paragraph {
  const trimmed = text.trim();
  return {
    text,
    index,
    length: trimmed.replace(/\s/g, '').length,
    blankBefore,
    blankAfter,
    dialogue: /^[「『“"‘]/u.test(trimmed),
    punctuation: (trimmed.match(/[?？!！…]+(?=[」』”"’\s]*$)/u)?.[0] ?? '')
      .normalize('NFKC')
      .replace(/\.{2,}/g, '…'),
    numbers: (trimmed.normalize('NFKC').match(/\d+/g) ?? []).join(','),
  };
}

function nonBlank(lines: readonly string[]): Paragraph[] {
  return lines.flatMap((text, index) =>
    text.trim()
      ? [
          describeParagraph(
            text,
            index,
            index > 0 && !lines[index - 1].trim(),
            index + 1 < lines.length && !lines[index + 1].trim()
          ),
        ]
      : []
  );
}

function joinAdjacent(previous: Paragraph | undefined, current: Paragraph): Paragraph | undefined {
  if (!previous || previous.index + 1 !== current.index) return undefined;
  if (previous.dialogue && current.dialogue) return undefined;
  return describeParagraph(
    `${previous.text}\n${current.text}`,
    previous.index,
    previous.blankBefore,
    current.blankAfter
  );
}

function matchCost(ja: Paragraph, ko: Paragraph, ratio: number): number {
  const lengthCost = Math.min(
    3.5,
    Math.abs(Math.log((ko.length + 3) / (ja.length * ratio + 3))) * 1.45
  );
  return (
    lengthCost +
    (ja.dialogue !== ko.dialogue ? 0.95 : 0) +
    (ja.blankBefore !== ko.blankBefore ? 0.3 : 0) +
    (ja.blankAfter !== ko.blankAfter ? 0.3 : 0) +
    (ja.punctuation !== ko.punctuation ? 0.32 : 0) +
    (ja.numbers && ko.numbers && ja.numbers !== ko.numbers ? 1 : 0)
  );
}

const steps = [
  [1, 1],
  [0, 1],
  [1, 0],
  [1, 2],
  [2, 1],
] as const;
type Step = (typeof steps)[number];
const gapCost = (p: Paragraph) => 1.1 + Math.min(p.length, 60) / 90;

function align(ja: Paragraph[], ko: Paragraph[]): Step[] {
  const delta = ko.length - ja.length;
  const margin = 24;

  if (Math.abs(delta) > 96 || Math.max(ja.length, ko.length) > 4_000) {
    return [
      ...Array.from({ length: Math.min(ja.length, ko.length) }, () => steps[0]),
      ...Array.from({ length: Math.abs(delta) }, () => steps[delta > 0 ? 1 : 2]),
    ];
  }

  const from = Math.min(0, delta) - margin;
  const to = Math.max(0, delta) + margin;
  const width = to - from + 1;
  const offset = (i: number, j: number) => i * width + j - i - from;
  const best = new Float64Array((ja.length + 1) * width).fill(Infinity);
  const previous = new Uint8Array(best.length);
  const sourceLength = ja.reduce((sum, line) => sum + line.length, 0);
  const targetLength = ko.reduce((sum, line) => sum + line.length, 0);
  const ratio = Math.min(1.5, Math.max(0.6, targetLength / Math.max(1, sourceLength)));
  const jaJoined = ja.map((line, i) => joinAdjacent(ja[i - 1], line));
  const koJoined = ko.map((line, i) => joinAdjacent(ko[i - 1], line));
  best[offset(0, 0)] = 0;

  for (let i = 0; i <= ja.length; i++) {
    for (let j = Math.max(0, i + from); j <= Math.min(ko.length, i + to); j++) {
      const at = offset(i, j);
      for (const [step, [di, dj]] of steps.entries()) {
        const prior = j - dj - (i - di);
        if (i < di || j < dj || prior < from || prior > to) continue;
        const left = di === 2 ? jaJoined[i - 1] : ja[i - 1];
        const right = dj === 2 ? koJoined[j - 1] : ko[j - 1];
        if ((di && !left) || (dj && !right)) continue;
        if ((di === 2 && right!.length < 8) || (dj === 2 && left!.length < 8)) continue;
        const cost =
          di === 0
            ? gapCost(right!) + (i < ja.length ? 0.02 : 0)
            : dj === 0
              ? gapCost(left!) + (j < ko.length ? 0.02 : 0)
              : matchCost(left!, right!, ratio) + (di + dj === 3 ? 0.8 : 0);
        const score = best[offset(i - di, j - dj)] + cost;
        if (score < best[at] - 1e-9) {
          best[at] = score;
          previous[at] = step;
        }
      }
    }
  }

  const result: Step[] = [];
  for (let i = ja.length, j = ko.length; i || j;) {
    const step = steps[previous[offset(i, j)]];
    result.push(step);
    i -= step[0];
    j -= step[1];
  }
  return result.reverse();
}

export type ParaPairRow =
  | { kind: 'spacer' }
  | { kind: 'pair'; idx: string; ja: string; ko: string; koLineIndexes: number[] };

export function buildParaPairs(
  sourceParagraphs: ReadonlyArray<{ idx: string; text: string }>,
  translatedText: string
) {
  const sourceLines = sourceParagraphs.map(({ text }) => text);
  const targetLines = splitTranslationLines(translatedText).map(({ text }) => text.trim());
  const ja = nonBlank(sourceLines);
  const ko = nonBlank(targetLines);
  const exactLayout =
    sourceLines.length === targetLines.length &&
    ja.length === ko.length &&
    ja.every((line, i) => line.index === ko[i].index);
  const pairs = exactLayout ? ja.map(() => steps[0]) : align(ja, ko);
  const rows: ParaPairRow[] = [];
  let si = 0,
    ti = 0,
    sourceIndex = 0;

  for (const [di, dj] of pairs) {
    const source = ja.slice(si, si + di);
    const target = ko.slice(ti, ti + dj);
    while (di > 0 && sourceIndex < source[0].index) {
      rows.push({ kind: 'spacer' });
      sourceIndex++;
    }
    rows.push({
      kind: 'pair',
      idx: di ? sourceParagraphs[source[0].index].idx : `ko-extra-${target[0].index}`,
      ja: source.map((p) => p.text).join('\n'),
      ko: target.map((p) => p.text).join('\n'),
      koLineIndexes: target.map(({ index }) => index),
    });
    if (di) sourceIndex = source[di - 1].index + 1;
    si += di;
    ti += dj;
  }
  while (sourceIndex++ < sourceLines.length) rows.push({ kind: 'spacer' });
  return {
    rows,
    sourceNonBlank: ja.length,
    koNonBlank: ko.length,
    mismatch: pairs.some(([di, dj]) => di !== 1 || dj !== 1),
  };
}
