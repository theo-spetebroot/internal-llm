import { z } from 'zod';

import { LlmError, type LlmErrorCode } from '../llm.errors.js';
import type {
  LlmChatResult,
  LlmMessage,
  LlmProvider,
  LlmRequestOptions,
  LlmUsage,
} from '../llm.types.js';
import { readServerSentEvents } from './server-sent-events.js';

export interface OpenAiCompatibleOptions {
  /** Base URL of the API, `/v1` included, for example `http://localhost:11434/v1`. */
  baseUrl: string;
  model: string;
  /** Sent as a bearer token when set; many servers (Ollama) need none. */
  apiKey?: string | undefined;
  /** Sent as `reasoning_effort` when set; left out of the request otherwise. */
  reasoningEffort?: ReasoningEffort | undefined;
}

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';

/** Longest part of an error body put in the message of the error (it is only ever logged). */
const MAX_ERROR_DETAIL = 500;

const usageSchema = z.object({
  prompt_tokens: z.number().int().nonnegative(),
  completion_tokens: z.number().int().nonnegative(),
});

/**
 * Only what the provider reads of a reply; the rest (`id`, `system_fingerprint`, `timings`…) is
 * dropped. The format is documented in docs/llm-server.md.
 */
const completionSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullish() }) })).min(1),
  usage: usageSchema.nullish().catch(undefined),
});

/**
 * A chunk of a streamed reply. The first ones carry the text in `delta.content` (and, for a
 * reasoning model that thinks, `delta.reasoning`, which is ignored). With `include_usage`, the
 * last one has no choice at all and the usage. An error can also come as a chunk.
 */
const streamChunkSchema = z.object({
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullish(),
            // Where servers put the reasoning: `reasoning` (Ollama) or `reasoning_content`.
            reasoning: z.string().nullish(),
            reasoning_content: z.string().nullish(),
          })
          .optional(),
      }),
    )
    .default([]),
  usage: usageSchema.nullish().catch(undefined),
  error: z.unknown().optional(),
});

/** What ends a streamed reply, after the last chunk. */
const STREAM_END = '[DONE]';

export function toLlmUsage(usage: z.infer<typeof usageSchema>): LlmUsage {
  return { promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens };
}

/**
 * Provider for any server that implements the OpenAI chat completions API (Ollama, vLLM,
 * llama.cpp, LM Studio…). See docs/llm-server.md for the exact format.
 */
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name = 'openai-compatible';
  private readonly url: string;

  constructor(private readonly options: OpenAiCompatibleOptions) {
    this.url = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  }

  async chat(messages: LlmMessage[], { signal }: LlmRequestOptions): Promise<LlmChatResult> {
    const response = await this.post(this.requestBody(messages, false), signal);

    let json: unknown;
    try {
      json = await response.json();
    } catch (error) {
      if (signal.aborted) throw error;
      throw new LlmError('LLM_ERROR', 'The model server sent a reply that is not valid JSON', {
        cause: error,
      });
    }
    const parsed = completionSchema.safeParse(json);
    const text = parsed.data?.choices[0]?.message.content;
    if (!parsed.success) {
      throw new LlmError('LLM_ERROR', 'The model server sent a reply of an unknown shape', {
        cause: parsed.error,
      });
    }
    if (text === undefined || text === null || text === '') {
      throw new LlmError('LLM_ERROR', 'The model returned an empty answer');
    }
    return { text, usage: parsed.data.usage ? toLlmUsage(parsed.data.usage) : undefined };
  }

  /**
   * Streams the answer: yields the text of each chunk as it arrives and returns the usage from
   * the last chunk, if the server sent one. While the model reasons, yields empty pieces as
   * signs of life (see `LlmProvider.chatStream`). A stream that stops before `[DONE]` (the server
   * died, the proxy cut it) is an error, not a shorter answer.
   */
  async *chatStream(
    messages: LlmMessage[],
    { signal }: LlmRequestOptions,
  ): AsyncGenerator<string, LlmUsage | undefined> {
    const response = await this.post(this.requestBody(messages, true), signal);
    if (response.body === null) {
      throw new LlmError('LLM_ERROR', 'The model server sent no body for a streamed answer');
    }

    let usage: LlmUsage | undefined;
    let answered = false;
    let ended = false;
    for await (const data of readServerSentEvents(response.body)) {
      if (data === STREAM_END) {
        ended = true;
        break;
      }
      const chunk = parseStreamChunk(data);
      const delta = chunk.choices[0]?.delta;
      if (delta?.content) {
        answered = true;
        yield delta.content;
      } else if (delta?.reasoning || delta?.reasoning_content) {
        // The reasoning is not kept, but it shows the model is working: an empty piece tells
        // the caller not to take the silence for a stall.
        yield '';
      }
      if (chunk.usage) usage = toLlmUsage(chunk.usage);
    }

    if (!ended) {
      throw new LlmError('LLM_ERROR', 'The model server closed the stream before the end');
    }
    if (!answered) throw new LlmError('LLM_ERROR', 'The model returned an empty answer');
    return usage;
  }

  /** The body of a request; `stream` tells whether the answer is wanted as server-sent events. */
  protected requestBody(messages: LlmMessage[], stream: boolean): Record<string, unknown> {
    return {
      model: this.options.model,
      messages,
      stream,
      // Without it the server sends no usage when streaming.
      ...(stream ? { stream_options: { include_usage: true } } : {}),
      ...(this.options.reasoningEffort === undefined
        ? {}
        : { reasoning_effort: this.options.reasoningEffort }),
    };
  }

  /**
   * Sends the request. Resolves with the response once the server answered with a success
   * status; an error status becomes an `LlmError`, a connection failure is left as the
   * `fetch` error (`LlmService` recognises it as `LLM_UNAVAILABLE`).
   */
  protected async post(body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.options.apiKey) headers['Authorization'] = `Bearer ${this.options.apiKey}`;

    const response = await fetch(this.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) throw await this.failure(response);
    return response;
  }

  private async failure(response: Response): Promise<LlmError> {
    const body = await response.text().catch(() => '');
    const detail = body.slice(0, MAX_ERROR_DETAIL);
    return new LlmError(
      codeOfFailedStatus(response.status, body),
      `The model server answered ${String(response.status)}${detail === '' ? '' : `: ${detail}`}`,
    );
  }
}

/** The error body of an OpenAI-style server, or the plain `{"error": "…"}` of Ollama's own API. */
const errorBodySchema = z.object({
  error: z.union([z.string(), z.object({ message: z.string() })]),
});

function errorMessageOf(body: string): string {
  try {
    const parsed = errorBodySchema.safeParse(JSON.parse(body));
    if (!parsed.success) return '';
    return typeof parsed.data.error === 'string' ? parsed.data.error : parsed.data.error.message;
  } catch {
    return '';
  }
}

/**
 * What a status other than 2xx means for the user:
 * - 404 with a message about the model (Ollama: "model 'x' not found", vLLM: "The model `x` does
 *   not exist"): the configured model is not on the server. Any other 404 is not that, for
 *   example a base URL without `/v1`, which answers a bare "404 page not found";
 * - 502, 503 and 504 (a proxy in front of the server that cannot reach it, a server that is
 *   busy or still loading): the model cannot be reached for now;
 * - anything else (400, 401, 500…): an error of the model server, which only the logs detail.
 */
function codeOfFailedStatus(status: number, body: string): LlmErrorCode {
  if (status === 404 && /model/i.test(errorMessageOf(body))) return 'LLM_MODEL_NOT_FOUND';
  if (status === 502 || status === 503 || status === 504) return 'LLM_UNAVAILABLE';
  return 'LLM_ERROR';
}

function parseStreamChunk(data: string): z.infer<typeof streamChunkSchema> {
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch (error) {
    throw new LlmError('LLM_ERROR', 'The model server sent a chunk that is not valid JSON', {
      cause: error,
    });
  }
  const parsed = streamChunkSchema.safeParse(json);
  if (!parsed.success) {
    throw new LlmError('LLM_ERROR', 'The model server sent a chunk of an unknown shape', {
      cause: parsed.error,
    });
  }
  if (parsed.data.error !== undefined && parsed.data.error !== null) {
    const detail = JSON.stringify(parsed.data.error).slice(0, MAX_ERROR_DETAIL);
    throw new LlmError('LLM_ERROR', `The model server reported an error: ${detail}`);
  }
  return parsed.data;
}
