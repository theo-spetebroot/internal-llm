import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

/** What the fake server received: the headers and the JSON body of a request. */
export interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: unknown;
}

export type FakeLlmHandler = (
  request: RecordedRequest,
  response: ServerResponse,
  raw: IncomingMessage,
) => void | Promise<void>;

/**
 * A model server that speaks the OpenAI chat completions format, over a real HTTP socket on
 * the loopback interface: tests replay what Ollama sends without depending on one. Each test
 * sets the `handler` that answers, then reads what was received in `requests`.
 */
export class FakeLlmServer {
  readonly requests: RecordedRequest[] = [];
  /** Responses whose connection the client closed before the server had finished. */
  aborted = 0;
  handler: FakeLlmHandler = defaultHandler;
  private readonly server: Server;

  constructor() {
    this.server = createServer((raw, response) => {
      response.on('close', () => {
        if (!response.writableEnded) this.aborted += 1;
      });
      void this.handle(raw, response);
    });
  }

  /** Listens on a free port. */
  async start(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.listen(0, '127.0.0.1', resolve);
    });
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });
  }

  /** Base URL to give the provider, like `LLM_BASE_URL` (the `/v1` prefix included). */
  get baseUrl(): string {
    const { port } = this.server.address() as AddressInfo;
    return `http://127.0.0.1:${String(port)}/v1`;
  }

  /** Forgets the requests and goes back to the default answer. */
  reset(): void {
    this.requests.length = 0;
    this.aborted = 0;
    this.handler = defaultHandler;
  }

  /** The body of the last request, as the provider sent it. */
  get lastBody(): Record<string, unknown> {
    return (this.requests.at(-1)?.body ?? {}) as Record<string, unknown>;
  }

  private async handle(raw: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of raw) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Kept as text: some tests send nothing that parses.
    }
    const request: RecordedRequest = {
      method: raw.method ?? '',
      url: raw.url ?? '',
      headers: raw.headers,
      body,
    };
    this.requests.push(request);
    await this.handler(request, response, raw);
  }
}

const defaultHandler: FakeLlmHandler = (_request, response) => {
  replyJson(response, 200, completion('Hello'));
};

export function replyJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

/** A non-streamed reply, shaped like Ollama's. */
export function completion(
  text: string | null,
  usage: { prompt_tokens: number; completion_tokens: number } | null = {
    prompt_tokens: 29,
    completion_tokens: 3,
  },
  extraMessageFields: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'chatcmpl-1',
    object: 'chat.completion',
    model: 'fake',
    system_fingerprint: 'fp_ollama',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: text, ...extraMessageFields },
        finish_reason: 'stop',
      },
    ],
    ...(usage
      ? { usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens } }
      : {}),
  };
}

/** The error body of an OpenAI-style server. */
export function errorBody(message: string, type = 'api_error'): Record<string, unknown> {
  return { error: { message, type, param: null, code: null } };
}

/** One server-sent event carrying a JSON chunk of a streamed reply. */
export function sseEvent(chunk: unknown): string {
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

export const SSE_DONE = 'data: [DONE]\n\n';

/** A chunk with a piece of the answer, as Ollama sends it (the first one also has the role). */
export function deltaEvent(text: string, delta: Record<string, unknown> = {}): string {
  return sseEvent({
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    model: 'fake',
    choices: [{ index: 0, delta: { content: text, ...delta }, finish_reason: null }],
  });
}

/** The chunk that closes the answer: an empty delta and a finish reason. */
export function finishEvent(): string {
  return sseEvent({
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    model: 'fake',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
  });
}

/**
 * The chunk Ollama sends after the last choice when `stream_options.include_usage` is set: no
 * choice at all, the usage, and a non-standard `timings` field.
 */
export function usageEvent(promptTokens: number, completionTokens: number): string {
  return sseEvent({
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    model: 'fake',
    choices: [],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
    timings: { prompt_n: promptTokens, prompt_ms: 12, predicted_n: completionTokens },
  });
}

/** A complete streamed reply for the given pieces of text, usage chunk and `[DONE]` included. */
export function streamedAnswer(
  pieces: string[],
  usage: { prompt: number; completion: number } | null = { prompt: 19, completion: pieces.length },
): string {
  return [
    ...pieces.map((piece, index) => deltaEvent(piece, index === 0 ? { role: 'assistant' } : {})),
    finishEvent(),
    ...(usage ? [usageEvent(usage.prompt, usage.completion)] : []),
    SSE_DONE,
  ].join('');
}

/** Starts a `text/event-stream` reply. */
export function openStream(response: ServerResponse): void {
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
}

/**
 * Writes `text` in network writes of `size` bytes, one turn of the event loop apart so that
 * the client gets them, as often as the network allows, as separate reads. (The exact cuts are
 * tested without a network, in server-sent-events.spec.ts.)
 */
export async function writeInPieces(
  response: ServerResponse,
  text: string,
  size: number,
): Promise<void> {
  const bytes = Buffer.from(text, 'utf8');
  for (let start = 0; start < bytes.length; start += size) {
    if (response.destroyed) return;
    response.write(bytes.subarray(start, start + size));
    await new Promise((resolve) => setImmediate(resolve));
  }
}
