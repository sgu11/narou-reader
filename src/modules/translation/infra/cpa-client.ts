import type { ModelWorkload, ReasoningEffort } from '@/lib/env';
import { recordLlmProviderError } from '@/lib/ops-metrics';
import {
  assertCpaReturnedModel,
  buildCpaRequestContract,
  parseCpaJsonCompletion,
  parseCpaResponsesCompletion,
  parseCpaSseCompletion,
  type ParsedCpaCompletion,
} from './cpa-contract';

export class CpaCompletionHttpError extends Error {
  readonly code?: string;

  constructor(
    readonly status: number,
    body: string
  ) {
    super(`CPA API error ${status}: ${body.slice(0, 200)}`);
    this.name = 'CpaCompletionHttpError';
    try {
      const payload = JSON.parse(body);
      if (typeof payload?.error?.code === 'string') this.code = payload.error.code;
    } catch {}
  }
}

export async function callCpaCompletion(input: {
  operation: string;
  workload: ModelWorkload;
  apiKey: string;
  apiUrl: string;
  modelName: string;
  messages: Array<Record<string, unknown>>;
  reasoning: ReasoningEffort;
  temperature: number;
  maxTokens: number;
  responseFormat?: { type: 'json_object' | 'text' };
  timeoutMs?: number;
}): Promise<ParsedCpaCompletion> {
  const contract = buildCpaRequestContract(input);
  const response = await fetch(`${input.apiUrl.replace(/\/$/, '')}/${contract.endpoint}`, {
    method: 'POST',
    signal: AbortSignal.timeout(input.timeoutMs ?? 120_000),
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(contract.body),
  });
  if (!response.ok) {
    const errorBody = await response.text();
    await recordLlmProviderError('cpa', input.operation, response.status);
    throw new CpaCompletionHttpError(response.status, errorBody);
  }
  const raw = await response.text();
  const completion =
    contract.endpoint === 'responses'
      ? parseCpaResponsesCompletion(raw)
      : contract.stream
        ? parseCpaSseCompletion(raw)
        : parseCpaJsonCompletion(raw);
  assertCpaReturnedModel(input.modelName, completion.returnedModelName);
  return completion;
}
