import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/translation-models/route';
import { env } from '@/lib/env';
import { callChatCompletion } from '@/modules/translation/infra/chat-completion';
import { isSupportedTranslationModel } from '@/modules/translation/infra/model-catalog';
import {
  createTranslationProvider,
  resolveProviderKind,
} from '@/modules/translation/infra/translation-provider-factory';

vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => null }));

const modelName = 'opencode-go/deepseek-v4.1-flash';
const completionsUrl = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
const originalKey = env.OPENCODE_API_KEY;
const originalProvider = env.TRANSLATION_PROVIDER;

beforeEach(() => {
  env.TRANSLATION_PROVIDER = 'opencode-go';
});

afterEach(() => {
  env.OPENCODE_API_KEY = originalKey;
  env.TRANSLATION_PROVIDER = originalProvider;
  vi.unstubAllGlobals();
});

describe('OpenCode Go', () => {
  it('uses the same authenticated Go catalog for settings, episode translation and JSON workloads', async () => {
    env.OPENCODE_API_KEY = 'test-go-key';
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          data: [
            {
              id: 'deepseek-v4.1-flash',
              name: 'DeepSeek V4.1 Flash',
              type: 'chat',
              limit: { context: 100_000, output: 2048 },
            },
            { id: 'kimi-k3', type: 'chat' },
            { id: 'image-model', type: 'image' },
            {
              id: 'text-embedding-3-small',
              type: 'embedding',
              limit: { context: 8192, output: 0 },
            },
          ],
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          model: 'deepseek-v4.1-flash',
          choices: [{ finish_reason: 'stop', message: { content: '안녕하세요.' } }],
          usage: { prompt_tokens: 25, completion_tokens: 5 },
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          model: 'deepseek-v4.1-flash',
          choices: [{ finish_reason: 'stop', message: { content: '{"entries":[]}' } }],
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    const catalog = await GET(
      new NextRequest('http://localhost/api/translation-models?provider=opencode-go')
    );
    expect(catalog.status).toBe(200);
    await expect(catalog.json()).resolves.toMatchObject({
      models: [{ id: modelName, name: 'DeepSeek V4.1 Flash' }],
    });
    await expect(isSupportedTranslationModel(modelName, 'opencode-go')).resolves.toBe(true);
    await expect(isSupportedTranslationModel('opencode-go/kimi-k3', 'opencode-go')).resolves.toBe(
      false
    );
    await expect(
      isSupportedTranslationModel('opencode-go/text-embedding-3-small', 'opencode-go')
    ).resolves.toBe(false);
    await expect(isSupportedTranslationModel(modelName, 'openrouter')).resolves.toBe(false);

    const sessionId = 'translation-session:test';
    const provider = createTranslationProvider(modelName, 'formal style', 'story glossary', {
      sessionId,
    });
    await expect(
      provider.translate(
        {
          sourceText: 'こんにちは。',
          sourceLanguage: 'ja',
          targetLanguage: 'ko',
        },
        'Story summary'
      )
    ).resolves.toMatchObject({
      provider: 'opencode-go',
      modelName,
      returnedModelName: 'deepseek-v4.1-flash',
      translatedText: '안녕하세요.',
      inputTokens: 25,
      outputTokens: 5,
      finishReason: 'stop',
    });
    await expect(
      callChatCompletion({
        operation: 'glossary',
        workload: 'extraction',
        providerKind: 'opencode-go',
        modelName,
        messages: [{ role: 'user', content: 'Return a JSON object with entries.' }],
        maxTokens: 100,
        temperature: 0.1,
        responseFormat: { type: 'json_object' },
        reasoning: 'low',
        sessionId,
      })
    ).resolves.toMatchObject({ provider: 'opencode-go', content: '{"entries":[]}' });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [catalogRequest, episodeRequest, glossaryRequest] = fetchMock.mock.calls;
    expect(catalogRequest[0]).toBe('https://opencode.ai/inference/go/v1/models');
    expect(new Headers(catalogRequest[1]?.headers).get('authorization')).toBe('Bearer test-go-key');
    expect(episodeRequest[0]).toBe(completionsUrl);
    expect(glossaryRequest[0]).toBe(completionsUrl);
    const episodeHeaders = new Headers(episodeRequest[1]?.headers);
    expect(episodeHeaders.get('authorization')).toBe('Bearer test-go-key');
    expect(episodeHeaders.get('user-agent')).toBe('Shosetu-Reader/1.0');
    const sessionHeader = episodeHeaders.get('x-opencode-session');
    expect(sessionHeader).toMatch(/^[a-f0-9]{64}$/);
    expect(new Headers(glossaryRequest[1]?.headers).get('x-opencode-session')).toBe(sessionHeader);
    expect(JSON.parse(String(episodeRequest[1]?.body))).toEqual({
      model: 'deepseek-v4.1-flash',
      max_tokens: 2048,
      temperature: 0.65,
      thinking: { type: 'disabled' },
      messages: expect.arrayContaining([
        expect.objectContaining({
          role: 'system',
          content: expect.stringContaining('story glossary'),
        }),
        expect.objectContaining({ role: 'user', content: expect.stringContaining('こんにちは。') }),
      ]),
    });
    expect(JSON.parse(String(glossaryRequest[1]?.body))).toEqual({
      model: 'deepseek-v4.1-flash',
      max_tokens: 100,
      thinking: { type: 'enabled' },
      reasoning_effort: 'low',
      messages: [{ role: 'user', content: 'Return a JSON object with entries.' }],
    });
  });

  it('sends the guarded Muse episode over Responses with medium and the expanded budget', async () => {
    env.OPENCODE_API_KEY = 'test-go-key-muse';
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'muse-spark-1.3-contributor' }] }))
      .mockResolvedValueOnce(
        Response.json({
          model: 'muse-spark-1.3-contributor',
          status: 'completed',
          reasoning: { effort: 'medium' },
          output: [
            { type: 'reasoning' },
            { type: 'message', content: [{ type: 'output_text', text: '[1] 안녕하세요.' }] },
          ],
          usage: {
            input_tokens: 25,
            output_tokens: 8,
            output_tokens_details: { reasoning_tokens: 3 },
          },
        })
      );
    vi.stubGlobal('fetch', fetchMock);
    const provider = createTranslationProvider(
      'opencode-go/muse-spark-1.3-contributor',
      undefined,
      undefined,
      {
        runtimeProfile: {
          episodePipeline: 'muse-spark-medium-v1',
          reasoning: 'off',
          maxTokens: 32_768,
          openRouterProviderHint: null,
        },
      }
    );
    await expect(
      provider.translate({
        sourceText: 'こんにちは。',
        sourceLanguage: 'ja',
        targetLanguage: 'ko',
      })
    ).resolves.toMatchObject({
      translatedText: '안녕하세요.',
      reasoningTokens: 3,
      finishReason: 'stop',
    });
    const [url, options] = fetchMock.mock.calls[1];
    expect(url).toBe('https://opencode.ai/inference/go/openai/v1/responses');
    const requestBody = JSON.parse(String(options?.body));
    expect(requestBody).toMatchObject({
      model: 'muse-spark-1.3-contributor',
      max_output_tokens: 32_768,
      reasoning: { effort: 'medium' },
      input: expect.arrayContaining([
        expect.objectContaining({
          role: 'system',
          content: expect.stringContaining('Copy the Japanese spelling exactly as written'),
        }),
      ]),
    });
    const system = requestBody.input.find((message: { role: string }) => message.role === 'system');
    expect(system?.content).toContain('Use a single space for an equals sign (= or ＝)');
  });

  it('doubles output token budget on finish_reason=length up to model maxOutputTokens', async () => {
    env.OPENCODE_API_KEY = 'test-go-key-trunc';
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          data: [
            {
              id: 'deepseek-v4.1-flash',
              name: 'DeepSeek V4.1 Flash',
              type: 'chat',
              limit: { context: 100_000, output: 16_384 },
            },
          ],
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          model: 'deepseek-v4.1-flash',
          choices: [{ finish_reason: 'length', message: { content: '잘린 문장' } }],
          usage: { prompt_tokens: 25, completion_tokens: 4096 },
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          model: 'deepseek-v4.1-flash',
          choices: [{ finish_reason: 'stop', message: { content: '완전한 번역.' } }],
          usage: { prompt_tokens: 25, completion_tokens: 5000 },
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    const provider = createTranslationProvider(modelName);
    const result = await provider.translate({
      sourceText: 'こんにちは。',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
    });

    expect(result.translatedText).toBe('완전한 번역.');
    expect(result.finishReason).toBe('stop');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const firstBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    const secondBody = JSON.parse(String(fetchMock.mock.calls[2][1]?.body));
    expect(secondBody.max_tokens).toBe(firstBody.max_tokens * 2);
  });

  it('sends DeepSeek off-workloads without thinking and routes Muse through Responses', async () => {
    env.OPENCODE_API_KEY = 'test-go-key-reasoning';
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          data: [
            {
              id: 'deepseek-v4.1-flash',
              name: 'DeepSeek V4.1 Flash',
              type: 'chat',
              limit: { context: 128_000, output: 16_384 },
            },
            {
              id: 'muse-spark-1.3-contributor',
              name: 'Muse Spark 1.3',
              type: 'chat',
              limit: { context: 128_000, output: 16_384 },
            },
          ],
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          model: 'deepseek-v4.1-flash',
          choices: [{ finish_reason: 'stop', message: { content: '[1] 안녕하세요.' } }],
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          model: 'deepseek-v4.1-flash',
          choices: [{ finish_reason: 'stop', message: { content: '안녕하세요.' } }],
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          model: 'deepseek-v4.1-flash',
          choices: [{ finish_reason: 'stop', message: { content: '요약 완료' } }],
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          model: 'muse-spark-1.3-contributor',
          status: 'completed',
          reasoning: { effort: 'low' },
          output: [
            { type: 'message', content: [{ type: 'output_text', text: '[1] 안녕하세요.' }] },
          ],
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    const dsProvider = createTranslationProvider('opencode-go/deepseek-v4.1-flash', '', '', {
      runtimeProfile: { reasoning: 'off', maxTokens: 4096, openRouterProviderHint: null },
    });
    const dsRes = await dsProvider.translate({
      sourceText: 'こんにちは。',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
    });
    expect(dsRes.translatedText).toBe('안녕하세요.');

    await dsProvider.translate({
      sourceText: '안녕하세요.',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
      repairInstructions: 'Fix term',
    });

    await callChatCompletion({
      operation: 'translation.session-summary',
      workload: 'summary',
      providerKind: 'opencode-go',
      modelName: 'opencode-go/deepseek-v4.1-flash',
      messages: [{ role: 'user', content: 'Summarize' }],
      maxTokens: 1024,
      temperature: 0.2,
    });

    const museProvider = createTranslationProvider(
      'opencode-go/muse-spark-1.3-contributor',
      '',
      '',
      {
        runtimeProfile: { reasoning: 'off', maxTokens: 4096, openRouterProviderHint: null },
      }
    );
    const museRes = await museProvider.translate({
      sourceText: 'こんにちは。',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
    });
    expect(museRes.translatedText).toBe('안녕하세요.');

    const dsTranslateBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(dsTranslateBody.thinking).toEqual({ type: 'disabled' });
    expect(dsTranslateBody.temperature).toBe(0.65);

    const dsRepairBody = JSON.parse(String(fetchMock.mock.calls[2][1]?.body));
    expect(dsRepairBody.thinking).toEqual({ type: 'disabled' });
    expect(dsRepairBody.temperature).toBe(0.3);

    const dsSummaryBody = JSON.parse(String(fetchMock.mock.calls[3][1]?.body));
    expect(dsSummaryBody.thinking).toEqual({ type: 'disabled' });

    const museTranslateBody = JSON.parse(String(fetchMock.mock.calls[4][1]?.body));
    expect(museTranslateBody.thinking).toBeUndefined();
    expect(museTranslateBody.reasoning_effort).toBeUndefined();
    expect(museTranslateBody.temperature).toBeUndefined();
    expect(museTranslateBody.reasoning).toEqual({ effort: 'low' });
    expect(fetchMock.mock.calls[4][0]).toBe('https://opencode.ai/inference/go/openai/v1/responses');
  });

  it('requires the Go key and keeps qualified IDs on their own endpoint', () => {
    expect(() => resolveProviderKind({ modelName, cpaApiKey: 'test-cpa-key' })).toThrow(
      'OPENCODE_API_KEY is not configured'
    );
    expect(() =>
      resolveProviderKind({
        modelName,
        providerPreference: 'openrouter',
        openRouterApiKey: 'test-or-key',
      })
    ).toThrow('requires OpenCode Go');
    expect(
      resolveProviderKind({
        modelName: 'kimi-k3',
        cpaApiKey: 'test-cpa-key',
        openCodeGoApiKey: 'test-go-key',
      })
    ).toBe('cpa');
  });
});
