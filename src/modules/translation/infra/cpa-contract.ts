import type { ModelWorkload, ReasoningEffort } from '@/lib/env';

type ChatMessage = Record<string, unknown>;
export type CpaEndpoint = 'chat/completions' | 'responses';

export function cpaEndpointForModel(modelName: string): CpaEndpoint {
  return modelName === 'muse-spark-1.3-contributor' ? 'responses' : 'chat/completions';
}

export class CpaModelContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CpaModelContractError';
  }
}

export interface CpaRequestContractInput {
  workload: ModelWorkload;
  modelName: string;
  messages: ChatMessage[];
  reasoning: ReasoningEffort;
  temperature: number;
  maxTokens: number;
  responseFormat?: { type: 'json_object' | 'text' };
}

export interface CpaRequestContract {
  body: Record<string, unknown>;
  stream: boolean;
  endpoint: CpaEndpoint;
}

export interface ParsedCpaCompletion {
  returnedModelName: string;
  content: string;
  finishReason: string;
  usage?: Record<string, unknown> & {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
  };
}

function isDeepSeekModel(modelName: string): boolean {
  return modelName === 'deepseek-v4-flash' || modelName === 'deepseek-v4-pro';
}

function isKimiModel(modelName: string): boolean {
  return modelName === 'kimi-k3' || modelName === 'kimi-k3-256k';
}

function isGpt56CpaModel(modelName: string): boolean {
  return (
    modelName === 'gpt-5.6-luna' || modelName === 'gpt-5.6-terra' || modelName === 'gpt-5.6-sol'
  );
}

export function cpaModelAcceptsMaxTokens(modelName: string): boolean {
  return isDeepSeekModel(modelName) || isKimiModel(modelName) || modelName === 'grok-4.5';
}

function requireReasoning(input: CpaRequestContractInput): void {
  if (input.reasoning === 'off') {
    throw new CpaModelContractError(
      `CPA model "${input.modelName}" requires reasoning, but the ${input.workload} workload is configured with reasoning "off". Configure low, high, or xhigh reasoning for this workload.`
    );
  }
}

function kimiReasoningEffort(reasoning: ReasoningEffort): 'low' | 'high' | 'max' {
  if (reasoning === 'off') {
    throw new CpaModelContractError('Kimi K3 reasoning cannot be disabled');
  }
  if (reasoning === 'xhigh') return 'max';
  return reasoning;
}

export function buildCpaRequestContract(input: CpaRequestContractInput): CpaRequestContract {
  const body: Record<string, unknown> = {
    model: input.modelName,
    messages: input.messages,
  };

  if (isDeepSeekModel(input.modelName)) {
    if (input.responseFormat) body.response_format = input.responseFormat;
    body.max_tokens = input.maxTokens;
    if (input.reasoning === 'off') {
      body.thinking = { type: 'disabled' };
      body.temperature = input.temperature;
    } else {
      body.thinking = { type: 'enabled' };
      body.reasoning_effort = input.reasoning === 'xhigh' ? 'max' : 'high';
    }
    return { body, stream: false, endpoint: 'chat/completions' };
  }

  if (isKimiModel(input.modelName)) {
    requireReasoning(input);
    if (input.responseFormat) body.response_format = input.responseFormat;
    body.reasoning_effort = kimiReasoningEffort(input.reasoning);
    body.max_tokens = input.maxTokens;
    body.stream = true;
    return { body, stream: true, endpoint: 'chat/completions' };
  }

  if (input.modelName === 'qwen3.8-max-preview') {
    requireReasoning(input);
    if (input.responseFormat) body.response_format = input.responseFormat;
    if (input.reasoning !== 'low') {
      throw new CpaModelContractError(
        `CPA model "${input.modelName}" is verified only with reasoning "low"; the ${input.workload} workload requested "${input.reasoning}".`
      );
    }
    body.enable_thinking = true;
    body.reasoning_effort = 'low';
    body.stream = true;
    // CPA’s Qwen preview can truncate the final content at max_tokens after streaming reasoning.
    return { body, stream: true, endpoint: 'chat/completions' };
  }

  if (input.modelName === 'grok-4.5') {
    requireReasoning(input);
    body.reasoning_effort = input.reasoning === 'xhigh' ? 'high' : input.reasoning;
    body.max_tokens = input.maxTokens;
    return { body, stream: false, endpoint: 'chat/completions' };
  }

  if (isGpt56CpaModel(input.modelName)) {
    requireReasoning(input);
    if (input.responseFormat) body.response_format = input.responseFormat;
    body.reasoning_effort = input.reasoning;
    // CPA accepted both token-limit fields for these GPT aliases but enforced neither in the route probe.
    return { body, stream: false, endpoint: 'chat/completions' };
  }

  if (input.modelName === 'muse-spark-1.3-contributor') {
    return {
      body: { model: input.modelName, input: input.messages },
      stream: false,
      endpoint: 'responses',
    };
  }

  return { body, stream: false, endpoint: 'chat/completions' };
}

const CPA_RETURNED_MODEL_ALIASES: Readonly<Record<string, readonly string[]>> = {
  'kimi-k3': ['k3'],
  'grok-4.5': ['grok-4.5-build'],
  'gemini-4-argon': ['gemini-4-argon-trial'],
};

export function cpaReturnedModelMatches(
  requestedModelName: string,
  returnedModelName: string
): boolean {
  return (
    returnedModelName === requestedModelName ||
    (CPA_RETURNED_MODEL_ALIASES[requestedModelName] ?? []).includes(returnedModelName)
  );
}

export function assertCpaReturnedModel(
  requestedModelName: string,
  returnedModelName: string | undefined
): asserts returnedModelName is string {
  if (!returnedModelName) {
    throw new CpaModelContractError(
      `CPA response for "${requestedModelName}" omitted the returned model receipt`
    );
  }
  if (!cpaReturnedModelMatches(requestedModelName, returnedModelName)) {
    throw new CpaModelContractError(
      `CPA returned model "${returnedModelName}" for requested model "${requestedModelName}"`
    );
  }
}

function parseJsonObject(raw: string, label: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new CpaModelContractError(`CPA returned malformed ${label}`);
  }
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function firstChoice(data: Record<string, unknown>): Record<string, unknown> | undefined {
  const choices = Array.isArray(data.choices) ? data.choices : [];
  return objectValue(choices[0]);
}

export function parseCpaJsonCompletion(raw: string): ParsedCpaCompletion {
  const data = parseJsonObject(raw, 'JSON response');
  const choice = firstChoice(data);
  const message = objectValue(choice?.message);
  const returnedModelName = stringValue(data.model);
  const finishReason = stringValue(choice?.finish_reason);
  const content = typeof message?.content === 'string' ? message.content : '';
  if (!returnedModelName || !finishReason || !content) {
    throw new CpaModelContractError(
      'CPA JSON response is incomplete (model, terminal finish_reason, and final content are required)'
    );
  }
  return {
    returnedModelName,
    content,
    finishReason,
    usage: objectValue(data.usage) as ParsedCpaCompletion['usage'],
  };
}

export function parseCpaResponsesCompletion(raw: string): ParsedCpaCompletion {
  const data = parseJsonObject(raw, 'Responses response');
  const returnedModelName = stringValue(data.model);
  const status = stringValue(data.status);
  const incompleteDetails = objectValue(data.incomplete_details);
  const output = Array.isArray(data.output) ? data.output : [];
  const content = output
    .flatMap((item) => {
      const record = objectValue(item);
      const parts = Array.isArray(record?.content) ? record.content : [];
      return parts
        .map((part) => objectValue(part))
        .filter((part) => part?.type === 'output_text')
        .map((part) => (typeof part?.text === 'string' ? part.text : ''));
    })
    .join('');
  if (!returnedModelName || !status || !content) {
    throw new CpaModelContractError(
      'CPA Responses response is incomplete (model, terminal status, and output_text are required)'
    );
  }
  if (status !== 'completed' && status !== 'incomplete') {
    throw new CpaModelContractError(`CPA Responses response ended with status "${status}"`);
  }

  const rawUsage = objectValue(data.usage);
  const inputDetails = objectValue(rawUsage?.input_tokens_details);
  const outputDetails = objectValue(rawUsage?.output_tokens_details);
  const usage = rawUsage
    ? {
        ...rawUsage,
        prompt_tokens: rawUsage.input_tokens as number | undefined,
        completion_tokens: rawUsage.output_tokens as number | undefined,
        cache_read_input_tokens: inputDetails?.cached_tokens as number | undefined,
        completion_tokens_details: {
          reasoning_tokens: outputDetails?.reasoning_tokens as number | undefined,
        },
      }
    : undefined;

  return {
    returnedModelName,
    content,
    finishReason:
      status === 'incomplete' && incompleteDetails?.reason === 'max_output_tokens'
        ? 'length'
        : status === 'completed'
          ? 'stop'
          : status,
    usage,
  };
}

export function parseCpaSseCompletion(raw: string): ParsedCpaCompletion {
  let returnedModelName: string | undefined;
  let content = '';
  let finishReason: string | undefined;
  let usage: ParsedCpaCompletion['usage'];
  let done = false;

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(':')) continue;
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (payload === '[DONE]') {
      done = true;
      continue;
    }
    const data = parseJsonObject(payload, 'SSE event');
    const eventModel = stringValue(data.model);
    if (eventModel) {
      if (returnedModelName && returnedModelName !== eventModel) {
        throw new CpaModelContractError('CPA SSE response changed model identity mid-stream');
      }
      returnedModelName = eventModel;
    }
    const choice = firstChoice(data);
    const delta = objectValue(choice?.delta);
    if (typeof delta?.content === 'string') content += delta.content;
    const eventFinishReason = stringValue(choice?.finish_reason);
    if (eventFinishReason) finishReason = eventFinishReason;
    const eventUsage = objectValue(data.usage);
    if (eventUsage) usage = eventUsage as ParsedCpaCompletion['usage'];
  }

  if (!done || !returnedModelName || !finishReason || !content) {
    throw new CpaModelContractError(
      'CPA SSE response is incomplete (DONE, model, terminal finish_reason, and final content are required)'
    );
  }
  return { returnedModelName, content, finishReason, usage };
}
