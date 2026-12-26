import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  completion,
  errorBody,
  FakeLlmServer,
  replyJson,
} from '../../../test/helpers/fake-llm-server.js';
import { isNetworkError, LlmError } from '../llm.errors.js';
import type { LlmMessage } from '../llm.types.js';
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
    it.each([400, 404, 500, 503])('fails with LLM_ERROR on a %i status', async (status) => {
      server.handler = (_request, response) => {
        replyJson(response, status, errorBody('something went wrong'));
      };

      const error = await failure(chat());

      expect(error).toBeInstanceOf(LlmError);
      expect((error as LlmError).code).toBe('LLM_ERROR');
      expect((error as LlmError).message).toContain(String(status));
      expect((error as LlmError).message).toContain('something went wrong');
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
