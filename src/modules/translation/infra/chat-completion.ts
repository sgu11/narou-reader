import {
  buildOpenRouterRoutingBodyForPolicy,
  env,
  providerHintFor,
  requireCpaApiUrl,
  resolveWorkloadProfile,
  type ModelWorkload,
  type ReasoningEffort,
} from '@/lib/env';
import { recordLlmProviderError, recordOpenRouterError } from '@/lib/ops-metrics';
import {
  buildDeepSeekReasoningBody,
  nativeModelId,
  normalizeDeepSeekUserId,
} from './deepseek-provider';
import { validateOpenRouterReasoningProfile } from './model-catalog';
import {
  requireInstanceProvider,
  resolveProviderKind,
  type TranslationProviderKind,
} from './translation-provider-factory';
import { buildCpaRequestContract, cpaEndpointForModel } from './cpa-contract';
import { callCpaCompletion } from './cpa-client';
import { callOpenCodeGoCompletion, OPENCODE_GO_COMPLETIONS_URL } from './opencode-go-client';

type ChatMessage = Record<string, unknown>;

export interface ChatCompletionEndpointInput {
  modelName: string;
  deepSeekApiKey?: string;
  openRouterApiKey?: string;
  cpaApiKey?: string;
  openCodeGoApiKey?: string;
  deepSeekApiUrl: string;
  cpaApiUrl?: string;
  providerKind?: TranslationProviderKind;
  apiKeyOverride?: string;
}

export interface ChatCompletionEndpoint {
  provider: TranslationProviderKind;
  url: string;
  apiKey: string;
}

export interface ChatCompletionBodyInput {
  provider: Exclude<TranslationProviderKind, 'opencode-go'>;
  workload: ModelWorkload;
  modelName: string;
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
  responseFormat?: { type: 'json_object' | 'text' };
  userId?: string;
  sessionId?: string;
  reasoning?: ReasoningEffort;
}

export interface ChatCompletionResult {
  provider: TranslationProviderKind;
  returnedModelName?: string;
  content: string;
  finishReason?: string;
  usage?: Record<string, unknown> & {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number | null } | null;
  };
}

export function resolveChatCompletionEndpoint(
  input: ChatCompletionEndpointInput
): ChatCompletionEndpoint {
  const provider = input.providerKind ?? resolveProviderKind(input);
  if (provider === 'opencode-go') {
    const apiKey = input.apiKeyOverride ?? input.openCodeGoApiKey;
    if (!apiKey) throw new Error('OPENCODE_API_KEY is not configured');
    return { provider, url: OPENCODE_GO_COMPLETIONS_URL, apiKey };
  }
  if (provider === 'deepseek-native') {
    const apiKey = input.apiKeyOverride ?? input.deepSeekApiKey;
    if (!apiKey) throw new Error('DEEPSEEK_API_KEY is not configured');
    return {
      provider,
      url: `${input.deepSeekApiUrl.replace(/\/$/, '')}/chat/completions`,
      apiKey,
    };
  }
  if (provider === 'cpa') {
    const apiUrl = requireCpaApiUrl(input.cpaApiUrl);
    const apiKey = input.apiKeyOverride ?? input.cpaApiKey;
    if (!apiKey) throw new Error('CPA_KEY is not configured');
    return {
      provider,
      url: `${apiUrl}/${cpaEndpointForModel(input.modelName)}`,
      apiKey,
    };
  }
  const apiKey = input.apiKeyOverride ?? input.openRouterApiKey;
  if (!apiKey) throw new Error('OPENROUTER_API_KEY is not configured');
  return {
    provider,
    url: 'https://openrouter.ai/api/v1/chat/completions',
    apiKey,
  };
}

export function buildChatCompletionBody(input: ChatCompletionBodyInput): Record<string, unknown> {
  if (input.provider === 'cpa') {
    return buildCpaRequestContract({
      workload: input.workload,
      modelName: input.modelName,
      messages: input.messages,
      reasoning: input.reasoning ?? resolveWorkloadProfile(input.workload).reasoning,
      temperature: input.temperature,
      maxTokens: input.maxTokens,
      responseFormat: input.responseFormat,
    }).body;
  }
  const body: Record<string, unknown> = {
    model: input.provider === 'deepseek-native' ? nativeModelId(input.modelName) : input.modelName,
    messages: input.messages,
    temperature: input.temperature,
    max_tokens: input.maxTokens,
  };
  if (input.responseFormat) body.response_format = input.responseFormat;

  const reasoning = input.reasoning ?? resolveWorkloadProfile(input.workload).reasoning;
  if (input.provider === 'deepseek-native') {
    const userId = normalizeDeepSeekUserId(input.userId);
    if (userId) body.user_id = userId;
    Object.assign(body, buildDeepSeekReasoningBody(reasoning));
  } else {
    if (input.sessionId) body.session_id = input.sessionId;
    Object.assign(
      body,
      buildOpenRouterRoutingBodyForPolicy({
        reasoning,
        providerHint: providerHintFor(input.modelName) ?? null,
      })
    );
  }

  return body;
}

export async function callChatCompletion(input: {
  operation: string;
  workload: ModelWorkload;
  modelName: string;
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
  responseFormat?: { type: 'json_object' | 'text' };
  userId?: string;
  sessionId?: string;
  timeoutMs?: number;
  providerKind?: TranslationProviderKind;
  apiKeyOverride?: string;
  reasoning?: ReasoningEffort;
}): Promise<ChatCompletionResult> {
  const endpoint = resolveChatCompletionEndpoint({
    modelName: input.modelName,
    deepSeekApiKey: env.DEEPSEEK_API_KEY,
    openRouterApiKey: env.OPENROUTER_API_KEY,
    cpaApiKey: env.CPA_KEY,
    openCodeGoApiKey: env.OPENCODE_API_KEY,
    deepSeekApiUrl: env.DEEPSEEK_API_URL,
    cpaApiUrl: env.CPA_API_URL,
    providerKind: requireInstanceProvider(input.providerKind),
    apiKeyOverride: input.apiKeyOverride,
  });

  if (endpoint.provider === 'opencode-go') {
    const reasoning = input.reasoning ?? resolveWorkloadProfile(input.workload).reasoning;
    return callOpenCodeGoCompletion({ ...input, reasoning, apiKey: endpoint.apiKey });
  }

  if (endpoint.provider === 'openrouter') {
    const profile = resolveWorkloadProfile(input.workload);
    await validateOpenRouterReasoningProfile({
      modelName: input.modelName,
      reasoning: input.reasoning ?? profile.reasoning,
      workload: input.workload,
    });
  }

  if (endpoint.provider === 'cpa') {
    const completion = await callCpaCompletion({
      operation: input.operation,
      workload: input.workload,
      apiKey: endpoint.apiKey,
      apiUrl: requireCpaApiUrl(env.CPA_API_URL),
      modelName: input.modelName,
      messages: input.messages,
      reasoning: input.reasoning ?? resolveWorkloadProfile(input.workload).reasoning,
      temperature: input.temperature,
      maxTokens: input.maxTokens,
      responseFormat: input.responseFormat,
      timeoutMs: input.timeoutMs,
    });
    return {
      provider: endpoint.provider,
      returnedModelName: completion.returnedModelName,
      content: completion.content,
      finishReason: completion.finishReason,
      usage: completion.usage,
    };
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${endpoint.apiKey}`,
    'Content-Type': 'application/json',
  };
  if (endpoint.provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/sgu11/narou-reader';
    headers['X-Title'] = 'Shosetu Reader';
  }

  const body = buildChatCompletionBody({
    provider: endpoint.provider,
    workload: input.workload,
    modelName: input.modelName,
    messages: input.messages,
    temperature: input.temperature,
    maxTokens: input.maxTokens,
    responseFormat: input.responseFormat,
    userId: input.userId,
    sessionId: input.sessionId,
    reasoning: input.reasoning,
  });

  const res = await fetch(endpoint.url, {
    method: 'POST',
    signal: AbortSignal.timeout(input.timeoutMs ?? 120_000),
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errorBody = await res.text();
    if (endpoint.provider === 'openrouter') {
      await recordOpenRouterError(input.operation, res.status);
    } else {
      await recordLlmProviderError(endpoint.provider, input.operation, res.status);
    }
    throw new Error(`${endpoint.provider} API error ${res.status}: ${errorBody.slice(0, 200)}`);
  }

  const data = await res.json();
  return {
    provider: endpoint.provider,
    returnedModelName:
      typeof data.model === 'string' && data.model.trim() ? data.model.trim() : undefined,
    content: data.choices?.[0]?.message?.content ?? '',
    finishReason: data.choices?.[0]?.finish_reason as string | undefined,
    usage: data.usage,
  };
}
