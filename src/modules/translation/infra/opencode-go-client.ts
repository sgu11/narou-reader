import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getOpenCodeGoModels, OPENCODE_GO_USER_AGENT } from '@/lib/opencode-go/models-cache';
import { recordLlmProviderError } from '@/lib/ops-metrics';
import {
  isModelForTranslationProvider,
  OPENCODE_GO_MUSE_MODEL,
  openCodeGoModelId,
  resolveOpenCodeGoReasoning,
  type OpenCodeGoReasoning,
} from '../domain/provider-routing';

export const OPENCODE_GO_COMPLETIONS_URL =
  'https://opencode.ai/inference/go/openai/v1/chat/completions';

const OPENCODE_GO_RESPONSES_URL = 'https://opencode.ai/inference/go/openai/v1/responses';

function openCodeGoHeaders(apiKey: string, sessionId: string) {
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'User-Agent': OPENCODE_GO_USER_AGENT,
    'x-opencode-session': createHash('sha256').update(sessionId).digest('hex'),
  };
}

export function isOpenCodeGoDeepSeekModel(modelId: string): boolean {
  return /^deepseek[-_]/i.test(modelId);
}

export function buildOpenCodeGoReasoningBody(
  modelId: string,
  reasoning?: OpenCodeGoReasoning
): Record<string, unknown> {
  if (!reasoning || !isOpenCodeGoDeepSeekModel(modelId)) return {};
  if (reasoning === 'off') return { thinking: { type: 'disabled' } };
  return {
    thinking: { type: 'enabled' },
    reasoning_effort: resolveOpenCodeGoReasoning(modelId, reasoning),
  };
}

const completionSchema = z.object({
  model: z.string().trim().min(1),
  choices: z
    .array(
      z.object({
        finish_reason: z.string(),
        message: z.object({ content: z.string().nullish() }),
      })
    )
    .min(1),
  usage: z
    .looseObject({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
      completion_tokens_details: z
        .looseObject({ reasoning_tokens: z.number().nullish() })
        .nullish(),
    })
    .nullish(),
});

export async function callOpenCodeGoCompletion(input: {
  operation: string;
  apiKey: string;
  modelName: string;
  messages: Array<Record<string, unknown>>;
  maxTokens: number;
  temperature?: number;
  reasoning?: OpenCodeGoReasoning;
  sessionId?: string;
  timeoutMs?: number;
}) {
  const modelId = openCodeGoModelId(input.modelName);
  if (!modelId) throw new Error('OpenCode Go model must use the opencode-go/ prefix');
  if (!isModelForTranslationProvider(input.modelName, 'opencode-go')) {
    throw new Error(`Unsupported OpenCode Go translation model: ${input.modelName}`);
  }

  const models = await getOpenCodeGoModels(input.apiKey);
  const model = models.find((entry) => entry.id === input.modelName);
  if (!model) throw new Error(`Unknown OpenCode Go model: ${input.modelName}`);

  const sessionId = input.sessionId ?? randomUUID();
  const effectiveMaxTokens = Math.min(input.maxTokens, model.maxOutputTokens ?? input.maxTokens);
  if (input.modelName === OPENCODE_GO_MUSE_MODEL) {
    const reasoning = resolveOpenCodeGoReasoning(input.modelName, input.reasoning ?? 'medium');
    return callOpenCodeGoMuseResponses({
      ...input,
      modelId,
      sessionId,
      effectiveMaxTokens,
      maxOutputTokens: model.maxOutputTokens,
      reasoning,
    });
  }

  const requestBody: Record<string, unknown> = {
    model: modelId,
    messages: input.messages,
    max_tokens: effectiveMaxTokens,
    ...buildOpenCodeGoReasoningBody(modelId, input.reasoning),
  };
  if (input.reasoning === 'off' && typeof input.temperature === 'number') {
    requestBody.temperature = input.temperature;
  }

  const response = await fetch(OPENCODE_GO_COMPLETIONS_URL, {
    method: 'POST',
    headers: openCodeGoHeaders(input.apiKey, sessionId),
    redirect: 'error',
    signal: AbortSignal.timeout(input.timeoutMs ?? 120_000),
    body: JSON.stringify(requestBody),
  });
  if (!response.ok) {
    await recordLlmProviderError('opencode-go', input.operation, response.status);
    throw new Error(`OpenCode Go completion HTTP ${response.status}`);
  }

  const data = completionSchema.safeParse(await response.json());
  if (!data.success)
    throw new Error('OpenCode Go returned an incomplete Chat Completions response');
  if (data.data.model !== modelId)
    throw new Error('OpenCode Go returned an unexpected DeepSeek model');
  const [choice] = data.data.choices;
  const finishReason = choice.finish_reason;
  const content = choice.message.content ?? '';
  if (finishReason !== 'length' && (finishReason !== 'stop' || !content.trim())) {
    throw new Error('OpenCode Go completion ended without usable text');
  }
  return {
    provider: 'opencode-go' as const,
    returnedModelName: data.data.model,
    content,
    finishReason,
    usage: data.data.usage ?? undefined,
    maxOutputTokens: model.maxOutputTokens,
  };
}

const museResponseSchema = z.object({
  model: z.string(),
  status: z.string(),
  incomplete_details: z.object({ reason: z.string() }).nullish(),
  reasoning: z.object({ effort: z.string().nullish() }).nullish(),
  output: z.array(
    z.object({
      type: z.string(),
      content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
    })
  ),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      input_tokens_details: z.object({ cached_tokens: z.number().optional() }).nullish(),
      output_tokens_details: z.object({ reasoning_tokens: z.number().optional() }).nullish(),
    })
    .nullish(),
});

async function callOpenCodeGoMuseResponses(input: {
  operation: string;
  apiKey: string;
  modelId: string;
  messages: Array<Record<string, unknown>>;
  effectiveMaxTokens: number;
  maxOutputTokens?: number;
  reasoning: string;
  sessionId: string;
  timeoutMs?: number;
}) {
  const response = await fetch(OPENCODE_GO_RESPONSES_URL, {
    method: 'POST',
    headers: openCodeGoHeaders(input.apiKey, input.sessionId),
    redirect: 'error',
    signal: AbortSignal.timeout(input.timeoutMs ?? 180_000),
    body: JSON.stringify({
      model: input.modelId,
      input: input.messages,
      max_output_tokens: input.effectiveMaxTokens,
      reasoning: { effort: input.reasoning },
    }),
  });
  if (!response.ok) {
    await recordLlmProviderError('opencode-go', input.operation, response.status);
    throw new Error(`OpenCode Go completion HTTP ${response.status}`);
  }
  const data = museResponseSchema.parse(await response.json());
  if (
    data.model !== input.modelId ||
    (data.reasoning?.effort && data.reasoning.effort !== input.reasoning)
  ) {
    throw new Error('OpenCode Go Muse returned an unexpected model or reasoning effort');
  }
  const length =
    data.status === 'incomplete' && data.incomplete_details?.reason === 'max_output_tokens';
  const content = data.output
    .filter((item) => item.type === 'message')
    .flatMap((item) => item.content ?? [])
    .filter((item) => item.type === 'output_text')
    .map((item) => item.text ?? '')
    .join('');
  if (!length && (data.status !== 'completed' || !content.trim())) {
    throw new Error('OpenCode Go Muse response ended without usable text');
  }
  const usage = data.usage;
  return {
    provider: 'opencode-go' as const,
    returnedModelName: data.model,
    content,
    finishReason: length ? 'length' : 'stop',
    maxOutputTokens: input.maxOutputTokens,
    usage: usage
      ? {
          prompt_tokens: usage.input_tokens,
          completion_tokens: usage.output_tokens,
          prompt_tokens_details: { cached_tokens: usage.input_tokens_details?.cached_tokens },
          completion_tokens_details: {
            reasoning_tokens: usage.output_tokens_details?.reasoning_tokens,
          },
        }
      : undefined,
  };
}
