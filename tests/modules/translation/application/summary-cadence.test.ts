import { describe, expect, it } from 'vitest';
import {
  buildStoryRecapEvidence,
  decodeStoryRecap,
  parseStoryRecap,
  renderStoryRecap,
  shouldGenerateSummary,
} from '@/modules/translation/application/translation-story-recap';

const previous = parseStoryRecap(
  '{"overview":"리나는 선배에게 존댓말을 쓴다.","recent":"둘은 성문에 도착했다."}',
  3
)!;

describe('translation story recap', () => {
  it('compacts as translated evidence accumulates and keeps a handoff at the end', () => {
    expect(
      shouldGenerateSummary({ previous: null, newEpisodes: 1, currentIndex: 0, isFinal: false })
    ).toBe(true);
    expect(
      shouldGenerateSummary({ previous, newEpisodes: 2, currentIndex: 3, isFinal: false })
    ).toBe(false);
    expect(
      shouldGenerateSummary({ previous, newEpisodes: 3, currentIndex: 3, isFinal: false })
    ).toBe(true);
    expect(
      shouldGenerateSummary({ previous, newEpisodes: 4, currentIndex: 4, isFinal: false })
    ).toBe(false);
    expect(
      shouldGenerateSummary({ previous, newEpisodes: 1, currentIndex: 4, isFinal: true })
    ).toBe(true);
    expect(
      shouldGenerateSummary({ previous, newEpisodes: 0, currentIndex: 4, isFinal: true })
    ).toBe(false);
  });

  it('keeps separate overview and recent sections with a service-owned position', () => {
    expect(decodeStoryRecap(JSON.stringify(previous))).toEqual(previous);
    expect(renderStoryRecap(previous)).toContain('Recent story recap:\n둘은 성문에 도착했다.');
    expect(renderStoryRecap(previous)).toContain('through episode 3');
    expect(parseStoryRecap('{"overview":"잘린 문장"}', 4)).toBeNull();
    expect(
      parseStoryRecap('{"overview":"이전 이야기","recent":"새 이야기","throughEpisode":99}', 4)
    ).toBeNull();
    expect(decodeStoryRecap('legacy unstructured summary')).toBeNull();
  });

  it('feeds intervening episodes to compaction in story order within a bounded excerpt', () => {
    const episode = (episodeNumber: number) => ({
      episodeNumber,
      titleJa: null,
      sourceText: `始まり ${'𠮷'.repeat(2000)} 終わり`,
      translatedText: '한국어',
    });
    const evidence = buildStoryRecapEvidence(renderStoryRecap(previous), [
      episode(6),
      episode(4),
      episode(5),
    ]);
    expect([...evidence.matchAll(/<episode number="(\d+)">/g)].map((match) => match[1])).toEqual([
      '4',
      '5',
      '6',
    ]);
    expect(evidence).toContain('終わり');
    expect(evidence).toContain('Recent story recap');
    expect(evidence.length).toBeLessThan(4600);
    expect(evidence.isWellFormed()).toBe(true);
  });
});
