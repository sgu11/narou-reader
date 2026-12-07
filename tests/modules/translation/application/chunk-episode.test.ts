import { describe, it, expect } from 'vitest';
import {
  shouldChunk,
  splitIntoChunks,
  reassembleChunks,
} from '@/modules/translation/application/chunk-episode';
import { sliceTranslationTail } from '@/modules/translation/domain/translation-text-boundary';

describe('shouldChunk', () => {
  it('returns false for text under threshold', () => {
    expect(shouldChunk('short text')).toBe(false);
  });

  it('returns true for text over the 7,500-char threshold and false below it', () => {
    expect(shouldChunk('あ'.repeat(7_500))).toBe(false);
    expect(shouldChunk('あ'.repeat(7_501))).toBe(true);
  });
});

describe('splitIntoChunks', () => {
  it('returns single-element array when no chunking needed', () => {
    const chunks = splitIntoChunks('短いテキストです。');
    expect(chunks).toHaveLength(1);
    expect(chunks[0].index).toBe(0);
    expect(chunks[0].total).toBe(1);
    expect(chunks[0].text).toBe('短いテキストです。');
  });

  it('targets 5,500 characters when splitting a long unbroken line', () => {
    const source = 'あ'.repeat(7_501);
    expect(splitIntoChunks(source).map(({ text }) => text.length)).toEqual([5_500, 2_001]);
    expect(splitIntoChunks(source.slice(1))).toHaveLength(1);
  });

  it('splits on double-newline boundaries', () => {
    const paras = Array.from({ length: 20 }, (_, i) => `パラグラフ${i + 1}`.repeat(500));
    const text = paras.join('\n\n');
    const chunks = splitIntoChunks(text);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(15_000);
    }
  });

  it('preserves supplementary characters at hard cuts and overlap boundaries', () => {
    const text = `前${'𠮷'.repeat(7_100)}後`;
    const chunks = splitIntoChunks(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(
      reassembleChunks(
        chunks.map(({ text }) => text),
        chunks
      )
    ).toBe(text);
    for (const chunk of chunks) {
      expect(chunk.text.isWellFormed()).toBe(true);
      expect(chunk.overlapSourceTail?.isWellFormed() ?? true).toBe(true);
    }
  });

  it('overlapSourceTail is set on chunks after the first', () => {
    const paras = Array.from({ length: 20 }, (_, i) => `パラグラフ${i + 1}`.repeat(500));
    const text = paras.join('\n\n');
    const chunks = splitIntoChunks(text);
    expect(chunks[0].overlapSourceTail).toBeUndefined();
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].overlapSourceTail).toBeDefined();
      expect(chunks[i].overlapSourceTail!.length).toBeLessThanOrEqual(500);
      expect(chunks[i].overlapSourceTail).toContain(chunks[i - 1].text.slice(-20));
    }
  });

  it('index and total are correct', () => {
    const paras = Array.from({ length: 20 }, (_, i) => `パラグラフ${i + 1}`.repeat(500));
    const text = paras.join('\n\n');
    const chunks = splitIntoChunks(text);
    const total = chunks.length;
    for (let i = 0; i < chunks.length; i++) {
      expect(chunks[i].index).toBe(i);
      expect(chunks[i].total).toBe(total);
    }
  });

  it('falls back to single newlines for single-paragraph text', () => {
    const lines = Array.from({ length: 30 }, (_, i) =>
      `ライン${i + 1}のテキストがここにあります。`.repeat(100)
    );
    const text = lines.join('\n');
    expect(text.includes('\n\n')).toBe(false);
    const chunks = splitIntoChunks(text);
    expect(chunks.length).toBeGreaterThan(1);
  });

  it('round-trips exact single and blank-line source separators through the chunk plan', () => {
    const lines = Array.from({ length: 60 }, (_, index) => `行${index + 1}`.repeat(250));
    const text = lines.map((line, index) => (index % 3 === 1 ? `\n${line}` : line)).join('\n');
    const chunks = splitIntoChunks(text);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.map((chunk) => `${chunk.text}${chunk.separatorAfter}`).join('')).toBe(text);
    expect(chunks.some((chunk) => chunk.separatorAfter === '\n\n')).toBe(true);
  });
});

describe('reassembleChunks', () => {
  it('uses a single newline as the conservative fallback', () => {
    const result = reassembleChunks(['A', 'B', 'C']);
    expect(result).toBe('A\nB\nC');
  });

  it('uses the original source separator plan when supplied', () => {
    const result = reassembleChunks(
      ['가', '나', '다'],
      [{ separatorAfter: '\n' }, { separatorAfter: '\n\n' }, { separatorAfter: '' }]
    );
    expect(result).toBe('가\n나\n\n다');
  });

  it('returns single chunk as-is', () => {
    const result = reassembleChunks(['only one']);
    expect(result).toBe('only one');
  });

  it('snaps sliceTranslationTail to paragraph or sentence boundaries instead of mid-sentence cuts', () => {
    const paragraphs = Array.from({ length: 12 }, (_, i) =>
      `第${i + 1}段落の文章がここに続いていく。`.repeat(3)
    );
    const full = paragraphs.join('\n');
    const tail = sliceTranslationTail(full, 500);
    expect(tail.length).toBeGreaterThanOrEqual(300);
    expect(tail.length).toBeLessThanOrEqual(700);
    expect(tail.startsWith('第')).toBe(true);
  });

  it('returns empty string for empty array', () => {
    const result = reassembleChunks([]);
    expect(result).toBe('');
  });
});
