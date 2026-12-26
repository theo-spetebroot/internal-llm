import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  completion,
  deltaEvent,
  errorBody,
  FakeLlmServer,
  finishEvent,
  openStream,
  replyJson,
  SSE_DONE,
  sseEvent,
  streamedAnswer,
  usageEvent,
  writeInPieces,
} from '../../../test/helpers/fake-llm-server.js';
import { isNetworkError, LlmError } from '../llm.errors.js';
import type { LlmMessage, LlmUsage } from '../llm.types.js';
import { OpenAiCompatibleProvider, type ReasoningEffort } from './openai-compatible.provider.js';

const MESSAGES: LlmMessage[] = [
  { role: 'system', content: 'Be brief.' },
  { role: 'user', content: 'Say hello.' },
];

const server = new FakeLlmServer();

function createProvider(
  options: { apiKey?: string; baseUrl?: string; reasoningEffort?: ReasoningEffort } = {},
) {
  return new OpenAiCompatibleProvider({
    baseUrl: options.baseUrl ?? server.baseUrl,
    model: 'qwen3.5:9b',
    ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
    reasoningEffort: options.reasoningEffort,
  });
}

function chat(provider = createProvider(), signal = new AbortController().signal) {
  return provider.chat(MESSAGES, { signal });
}

/** The error a call rejects with. */
async function failure(call: Promise<unknown>): Promise<unknown> {
  try {
    await call;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the call to fail');
}

describe('OpenAiCompatibleProvider.chat', () => {
  beforeAll(async () => {
    await server.start();
  });

  afterAll(async () => {
    await server.stop();
  });

  beforeEach(() => {
    server.reset();
  });

  describe('the request', () => {
    it('posts the conversation to the chat completions route, not streamed', async () => {
      await chat();

      const [request] = server.requests;
      expect(request?.method).toBe('POST');
      expect(request?.url).toBe('/v1/chat/completions');
      expect(request?.headers['content-type']).toBe('application/json');
      expect(request?.body).toEqual({ model: 'qwen3.5:9b', messages: MESSAGES, stream: false });
    });

    it.each(['none', 'low', 'medium', 'high'] as const)(
      'sends reasoning_effort=%s when it is set',
      async (reasoningEffort) => {
        await chat(createProvider({ reasoningEffort }));

        expect(server.lastBody['reasoning_effort']).toBe(reasoningEffort);
      },
    );

    it('sends no reasoning_effort when it is not set', async () => {
      await chat();

      expect(server.lastBody).not.toHaveProperty('reasoning_effort');
    });

    it('sends no Authorization header without an API key', async () => {
      await chat();

      expect(server.requests[0]?.headers).not.toHaveProperty('authorization');
    });

    it('sends the API key as a bearer token', async () => {
      await chat(createProvider({ apiKey: 'secret-key' }));

      expect(server.requests[0]?.headers.authorization).toBe('Bearer secret-key');
    });

    it('tolerates trailing slashes in the base URL', async () => {
      await chat(createProvider({ baseUrl: `${server.baseUrl}//` }));

      expect(server.requests[0]?.url).toBe('/v1/chat/completions');
    });
  });

  describe('the reply', () => {
    it('returns the text and the token usage the server reports', async () => {
      server.handler = (_request, response) => {
        replyJson(
          response,
          200,
          completion('Bonjour !', { prompt_tokens: 29, completion_tokens: 3 }),
        );
      };

      expect(await chat()).toEqual({
        text: 'Bonjour !',
        usage: { promptTokens: 29, completionTokens: 3 },
      });
    });

    it('returns no usage when the server gives none', async () => {
      server.handler = (_request, response) => {
        replyJson(response, 200, completion('Bonjour !', null));
      };

      expect((await chat()).usage).toBeUndefined();
    });

    it('ignores the fields it does not know, such as a reasoning', async () => {
      server.handler = (_request, response) => {
        replyJson(response, 200, {
          ...completion('Bonjour !', undefined, { reasoning: 'The user greets me…' }),
          timings: { prompt_ms: 12 },
        });
      };

      expect(await chat()).toEqual({
        text: 'Bonjour !',
        usage: { promptTokens: 29, completionTokens: 3 },
      });
    });

    it('never returns a reasoning, wherever the server puts it', async () => {
      server.handler = (_request, response) => {
        replyJson(
          response,
          200,
          completion('Bonjour !', undefined, {
            reasoning: 'secret thoughts',
            reasoning_content: 'more secret thoughts',
          }),
        );
      };

      expect(JSON.stringify(await chat())).not.toContain('thoughts');
    });

    it.each([
      ['no content', completion(null)],
      ['an empty content', completion('')],
      ['no choice', { choices: [] }],
      ['no choices at all', { object: 'chat.completion' }],
      ['a content that is not text', completion(null, null, { content: 42 })],
    ])('fails with LLM_ERROR on a reply with %s', async (_label, body) => {
      server.handler = (_request, response) => {
        replyJson(response, 200, body);
      };

      const error = await failure(chat());

      expect(error).toBeInstanceOf(LlmError);
      expect((error as LlmError).code).toBe('LLM_ERROR');
    });

    it('fails with LLM_ERROR on a reply that is not JSON', async () => {
      server.handler = (_request, response) => {
        response.writeHead(200, { 'Content-Type': 'text/html' });
        response.end('<html>Bad gateway</html>');
      };

      const error = await failure(chat());

      expect((error as LlmError).code).toBe('LLM_ERROR');
    });
  });

  describe('failures', () => {
    it.each([400, 401, 403, 404, 408, 429, 500, 501])(
      'fails with LLM_ERROR on a %i status',
      async (status) => {
        server.handler = (_request, response) => {
          replyJson(response, status, errorBody('something went wrong'));
        };

        const error = await failure(chat());

        expect(error).toBeInstanceOf(LlmError);
        expect((error as LlmError).code).toBe('LLM_ERROR');
        expect((error as LlmError).message).toContain(String(status));
        expect((error as LlmError).message).toContain('something went wrong');
      },
    );

    it.each([502, 503, 504])('fails with LLM_UNAVAILABLE on a %i status', async (status) => {
      server.handler = (_request, response) => {
        replyJson(response, status, errorBody('server busy, please try again'));
      };

      const error = await failure(chat());

      expect(error).toBeInstanceOf(LlmError);
      expect((error as LlmError).code).toBe('LLM_UNAVAILABLE');
      expect((error as LlmError).message).toContain(String(status));
    });

    it.each([
      ['Ollama', errorBody("model 'nope:1b' not found", 'not_found_error')],
      ['vLLM', errorBody('The model `nope` does not exist.', 'NotFoundError')],
      ['Ollama, in its own format', { error: "model 'nope:1b' not found" }],
    ])('fails with LLM_MODEL_NOT_FOUND on a 404 about the model (%s)', async (_server, body) => {
      server.handler = (_request, response) => {
        replyJson(response, 404, body);
      };

      const error = await failure(chat());

      expect(error).toBeInstanceOf(LlmError);
      expect((error as LlmError).code).toBe('LLM_MODEL_NOT_FOUND');
    });

    it.each([
      ['a bare page not found, as with a base URL without /v1', '404 page not found'],
      ['an HTML page', '<html>Not Found</html>'],
      ['a JSON that is not an error', '{"detail":"model"}'],
      ['another resource', JSON.stringify(errorBody('route not found', 'not_found_error'))],
    ])('does not take a 404 with %s for an unknown model', async (_label, body) => {
      server.handler = (_request, response) => {
        response.writeHead(404, { 'Content-Type': 'text/plain' });
        response.end(body);
      };

      const error = await failure(chat());

      expect((error as LlmError).code).toBe('LLM_ERROR');
    });

    it('keeps only the start of a very long error body', async () => {
      server.handler = (_request, response) => {
        replyJson(response, 500, errorBody('x'.repeat(10_000)));
      };

      const error = await failure(chat());

      expect((error as LlmError).message.length).toBeLessThan(700);
    });

    it('lets a refused connection through as a network error', async () => {
      const closed = new FakeLlmServer();
      await closed.start();
      const baseUrl = closed.baseUrl;
      await closed.stop();

      const error = await failure(chat(createProvider({ baseUrl })));

      expect(isNetworkError(error)).toBe(true);
    });
  });

  describe('cancellation', () => {
    it('closes the connection to the server when the signal aborts', async () => {
      server.handler = () => {
        // Never answers: the request stays pending until the client gives up.
      };
      const controller = new AbortController();
      const call = failure(chat(createProvider(), controller.signal));
      await vi.waitFor(() => {
        expect(server.requests).toHaveLength(1);
      });

      controller.abort(new Error('cancelled'));

      expect(await call).toBeInstanceOf(Error);
      await vi.waitFor(() => {
        expect(server.aborted).toBe(1);
      });
    });

    it('does not even call the server when the signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort(new Error('cancelled'));

      await failure(chat(createProvider(), controller.signal));

      expect(server.requests).toHaveLength(0);
    });
  });
});

/** What a streamed call gave: the pieces of text, and the usage it returned. */
interface Streamed {
  pieces: string[];
  usage: LlmUsage | undefined;
}

async function stream(
  provider = createProvider(),
  signal = new AbortController().signal,
): Promise<Streamed> {
  const iterator = provider.chatStream(MESSAGES, { signal });
  const pieces: string[] = [];
  for (;;) {
    const result = await iterator.next();
    if (result.done) return { pieces, usage: result.value };
    pieces.push(result.value);
  }
}

/** Replies with the given SSE text, written in one go. */
function replyStream(text: string): void {
  server.handler = (_request, response) => {
    openStream(response);
    response.end(text);
  };
}

describe('OpenAiCompatibleProvider.chatStream', () => {
  beforeAll(async () => {
    await server.start();
  });

  afterAll(async () => {
    await server.stop();
  });

  beforeEach(() => {
    server.reset();
  });

  describe('the request', () => {
    it('asks for a stream with the usage, and for no reasoning by default', async () => {
      replyStream(streamedAnswer(['Hello']));

      await stream(createProvider({ reasoningEffort: 'none', apiKey: 'secret-key' }));

      const [request] = server.requests;
      expect(request?.url).toBe('/v1/chat/completions');
      expect(request?.headers.authorization).toBe('Bearer secret-key');
      expect(request?.body).toEqual({
        model: 'qwen3.5:9b',
        messages: MESSAGES,
        stream: true,
        stream_options: { include_usage: true },
        reasoning_effort: 'none',
      });
    });
  });

  describe('the answer', () => {
    it('yields the pieces of text in order and returns the usage of the last chunk', async () => {
      replyStream(streamedAnswer(['Bon', 'jour', ' !'], { prompt: 19, completion: 12 }));

      expect(await stream()).toEqual({
        pieces: ['Bon', 'jour', ' !'],
        usage: { promptTokens: 19, completionTokens: 12 },
      });
    });

    it('returns no usage when the server sends none', async () => {
      replyStream(streamedAnswer(['Hello'], null));

      expect(await stream()).toEqual({ pieces: ['Hello'], usage: undefined });
    });

    it('ignores a usage that has no token counts', async () => {
      replyStream(
        deltaEvent('Hello') +
          finishEvent() +
          sseEvent({ choices: [], usage: { total_tokens: 3 } }) +
          SSE_DONE,
      );

      expect((await stream()).usage).toBeUndefined();
    });

    it('skips the chunks without text: the role, the end', async () => {
      replyStream(
        sseEvent({ choices: [{ delta: { role: 'assistant', content: '' } }] }) +
          deltaEvent('Hello') +
          sseEvent({ choices: [{ delta: { content: null } }] }) +
          finishEvent() +
          usageEvent(5, 1) +
          SSE_DONE,
      );

      expect((await stream()).pieces).toEqual(['Hello']);
    });

    it.each(['reasoning', 'reasoning_content'])(
      'turns a chunk with %s into an empty piece, a sign of life, and keeps its text out',
      async (field) => {
        replyStream(
          sseEvent({ choices: [{ delta: { [field]: 'Let me think…' } }] }) +
            sseEvent({ choices: [{ delta: { [field]: ' about it.' } }] }) +
            deltaEvent('Hello') +
            finishEvent() +
            SSE_DONE,
        );

        const { pieces } = await stream();

        expect(pieces).toEqual(['', '', 'Hello']);
      },
    );

    it('fails on an answer made only of reasoning', async () => {
      replyStream(
        sseEvent({ choices: [{ delta: { reasoning: 'Hmm…' } }] }) + finishEvent() + SSE_DONE,
      );

      const error = await failure(stream());

      expect((error as LlmError).code).toBe('LLM_ERROR');
      expect((error as LlmError).message).toContain('empty answer');
    });

    it.each([1, 2, 3, 7, 64])(
      'gives the same answer when the server writes it in pieces of %i bytes',
      async (size) => {
        const text = streamedAnswer(['Bonjour', ', voilà un été ', '\u{1f600} !'], {
          prompt: 7,
          completion: 3,
        });
        server.handler = async (_request, response) => {
          openStream(response);
          await writeInPieces(response, text, size);
          response.end();
        };

        expect(await stream()).toEqual({
          pieces: ['Bonjour', ', voilà un été ', '\u{1f600} !'],
          usage: { promptTokens: 7, completionTokens: 3 },
        });
      },
    );

    it('yields the text before the end of the stream, not all at the end', async () => {
      let release: () => void = () => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      server.handler = async (_request, response) => {
        openStream(response);
        response.write(deltaEvent('first'));
        await released;
        response.end(finishEvent() + SSE_DONE);
      };

      const iterator = createProvider().chatStream(MESSAGES, {
        signal: new AbortController().signal,
      });
      const first = await iterator.next();
      release();

      expect(first).toEqual({ done: false, value: 'first' });
      expect((await iterator.next()).done).toBe(true);
    });
  });

  describe('failures', () => {
    it.each([
      [404, errorBody("model 'nope' not found", 'not_found_error'), 'LLM_MODEL_NOT_FOUND'],
      [503, { error: 'server busy, please try again' }, 'LLM_UNAVAILABLE'],
      [500, errorBody('model runner has unexpectedly stopped'), 'LLM_ERROR'],
    ])('fails on a %i status, before any text', async (status, body, code) => {
      server.handler = (_request, response) => {
        replyJson(response, status, body);
      };

      const error = await failure(stream());

      expect(error).toBeInstanceOf(LlmError);
      expect((error as LlmError).code).toBe(code);
      expect((error as LlmError).message).toContain(String(status));
    });

    it('fails when the stream stops before [DONE], after the text it did send', async () => {
      replyStream(deltaEvent('Bon') + deltaEvent('jour'));
      const iterator = createProvider().chatStream(MESSAGES, {
        signal: new AbortController().signal,
      });

      expect(await iterator.next()).toEqual({ done: false, value: 'Bon' });
      expect(await iterator.next()).toEqual({ done: false, value: 'jour' });
      const error = await failure(iterator.next());

      expect(error).toBeInstanceOf(LlmError);
      expect((error as LlmError).code).toBe('LLM_ERROR');
      expect((error as LlmError).message).toContain('before the end');
    });

    it('fails when the connection breaks in the middle of the answer', async () => {
      server.handler = async (_request, response) => {
        openStream(response);
        response.write(deltaEvent('Bon'));
        await new Promise((resolve) => setTimeout(resolve, 20));
        response.destroy();
      };

      const error = await failure(stream());

      expect(isNetworkError(error)).toBe(true);
    });

    it('fails on a chunk that is not JSON', async () => {
      replyStream(deltaEvent('Bon') + 'data: {"choices": [\n\n' + SSE_DONE);

      const error = await failure(stream());

      expect((error as LlmError).code).toBe('LLM_ERROR');
      expect((error as LlmError).message).toContain('not valid JSON');
    });

    it('fails on a chunk of an unknown shape', async () => {
      replyStream(sseEvent({ choices: 'nope' }) + SSE_DONE);

      const error = await failure(stream());

      expect((error as LlmError).code).toBe('LLM_ERROR');
      expect((error as LlmError).message).toContain('unknown shape');
    });

    it('fails on an error the server sends as a chunk', async () => {
      replyStream(deltaEvent('Bon') + sseEvent(errorBody('the runner crashed')));

      const error = await failure(stream());

      expect((error as LlmError).code).toBe('LLM_ERROR');
      expect((error as LlmError).message).toContain('the runner crashed');
    });

    it.each([
      ['no text at all', finishEvent() + usageEvent(5, 0) + SSE_DONE],
      ['nothing but [DONE]', SSE_DONE],
      ['an empty body', ''],
    ])('fails on an answer with %s', async (_label, text) => {
      replyStream(text);

      const error = await failure(stream());

      expect((error as LlmError).code).toBe('LLM_ERROR');
    });
  });

  describe('cancellation', () => {
    /** Streams one piece, then stays silent until the client leaves. */
    function stallAfterFirstPiece(): void {
      server.handler = (_request, response) => {
        openStream(response);
        response.write(deltaEvent('first'));
      };
    }

    it('closes the connection to the server when the signal aborts mid-answer', async () => {
      stallAfterFirstPiece();
      const controller = new AbortController();
      const iterator = createProvider().chatStream(MESSAGES, { signal: controller.signal });
      expect(await iterator.next()).toEqual({ done: false, value: 'first' });

      const pending = failure(iterator.next());
      controller.abort(new Error('cancelled'));

      expect(await pending).toBeInstanceOf(Error);
      await vi.waitFor(() => {
        expect(server.aborted).toBe(1);
      });
    });

    it('closes the connection to the server when the reader stops early', async () => {
      stallAfterFirstPiece();
      const iterator = createProvider().chatStream(MESSAGES, {
        signal: new AbortController().signal,
      });
      expect(await iterator.next()).toEqual({ done: false, value: 'first' });

      await iterator.return(undefined);

      await vi.waitFor(() => {
        expect(server.aborted).toBe(1);
      });
    });

    it('closes the connection when the signal aborts before the first byte', async () => {
      server.handler = () => {
        // Never answers.
      };
      const controller = new AbortController();
      const call = failure(stream(createProvider(), controller.signal));
      await vi.waitFor(() => {
        expect(server.requests).toHaveLength(1);
      });

      controller.abort(new Error('cancelled'));

      expect(await call).toBeInstanceOf(Error);
      await vi.waitFor(() => {
        expect(server.aborted).toBe(1);
      });
    });
  });
});
