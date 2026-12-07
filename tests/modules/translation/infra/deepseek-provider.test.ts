import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildDeepSeekReasoningBody,
  DeepSeekProvider,
  normalizeDeepSeekUserId,
} from '@/modules/translation/infra/deepseek-provider';

afterEach(() => vi.unstubAllGlobals());

describe('DeepSeek episode translation requests', () => {
  it('uses the separate review-and-repair system prompt for contextual corrections', async () => {
    const revised = '[[body:1]] 그는 못마땅한 듯 입꼬리를 아래로 내렸다.';
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ choices: [{ message: { content: revised }, finish_reason: 'stop' }] })
      );
    vi.stubGlobal('fetch', fetchMock);
    const provider = new DeepSeekProvider('test-key', 'deepseek/deepseek-flash', 'Custom style.');
    await expect(
      provider.translate({
        sourceText: '[[body:1]] 그는 입을 ‘一’자로 휘었다.',
        sourceLanguage: 'ja',
        targetLanguage: 'ko',
        repairInstructions: 'Source evidence: 口をへの字に曲げた。',
        repairMode: 'contextual-review',
        singleAttempt: true,
      })
    ).resolves.toMatchObject({ translatedText: revised });

    const [system, user] = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).messages;
    expect(system.role).toBe('system');
    expect(system.content).toContain('Rewrite a flagged line as needed for natural Korean');
    expect(system.content).toContain('입꼬리를 아래로 내렸다');
    expect(system.content).not.toContain('Preserve all unaffected Korean wording');
    expect(user.content).toContain('Omit unresolved lines');
    expect(user.content).not.toContain('complete revised text');
  });

  it('asks for the exact Japanese spelling when the translation quotes the source', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        choices: [{ message: { content: '[1] 정(静)의 검사.' }, finish_reason: 'stop' }],
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const provider = new DeepSeekProvider('test-key', 'deepseek/deepseek-flash', 'Custom style.');

    await expect(
      provider.translate({
        sourceText: '静の剣士。',
        sourceLanguage: 'ja',
        targetLanguage: 'ko',
      })
    ).resolves.toMatchObject({ translatedText: '정(静)의 검사.' });

    const system = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).messages[0];
    expect(system).toMatchObject({
      role: 'system',
      content: expect.stringContaining('Copy the Japanese spelling exactly as written'),
    });
    expect(system.content).toContain('Use a single space for an equals sign (= or ＝)');
  });
});

describe('buildDeepSeekReasoningBody', () => {
  it('disables thinking when reasoning is off', () => {
    expect(buildDeepSeekReasoningBody('off')).toEqual({
      thinking: { type: 'disabled' },
    });
  });

  it('sends native DeepSeek low effort', () => {
    expect(buildDeepSeekReasoningBody('low')).toEqual({
      thinking: { type: 'enabled' },
      reasoning_effort: 'low',
    });
  });

  it('keeps high effort at DeepSeek high effort', () => {
    expect(buildDeepSeekReasoningBody('high')).toEqual({
      thinking: { type: 'enabled' },
      reasoning_effort: 'high',
    });
  });

  it('maps xhigh effort to DeepSeek max effort', () => {
    expect(buildDeepSeekReasoningBody('xhigh')).toEqual({
      thinking: { type: 'enabled' },
      reasoning_effort: 'max',
    });
  });
});

describe('normalizeDeepSeekUserId', () => {
  it('keeps provider-safe owner ids stable', () => {
    expect(normalizeDeepSeekUserId('user_019f2707-2201')).toBe('user_019f2707-2201');
  });

  it('removes disallowed characters without leaking raw text', () => {
    expect(normalizeDeepSeekUserId('user@example.com / novel 1')).toBe('user-example-com-novel-1');
  });

  it('returns undefined for empty input', () => {
    expect(normalizeDeepSeekUserId('   ')).toBeUndefined();
  });
});
