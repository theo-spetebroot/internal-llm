import type { Server } from 'node:http';

import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LLM_OPTIONS, LLM_PROVIDER, type LlmOptions } from '../src/llm/llm.service.js';
import { OpenAiCompatibleProvider } from '../src/llm/providers/openai-compatible.provider.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestUser, loginAs } from './helpers/auth.js';
import {
  completion,
  errorBody,
  FakeLlmServer,
  openStream,
  replyJson,
  sseEvent,
  streamedAnswer,
  deltaEvent,
  writeInPieces,
} from './helpers/fake-llm-server.js';
import { eventsOfType, parseSse } from './helpers/sse.js';
import { createTestApp, resetDatabase, type TestApp } from './helpers/test-app.js';

const llmServer = new FakeLlmServer();
/** Shared with the app, so that a test can switch streaming on and off. */
const llmOptions: LlmOptions = { stream: false, timeoutMs: 5_000 };

describe('OpenAI-compatible provider (e2e)', () => {
  let testApp: TestApp;
  let http: Server;
  let prisma: PrismaService;
  let cookie: string;
  let conversationId: string;

  beforeAll(async () => {
    await llmServer.start();
    testApp = await createTestApp((builder) =>
      builder
        .overrideProvider(LLM_PROVIDER)
        .useValue(
          new OpenAiCompatibleProvider({
            baseUrl: llmServer.baseUrl,
            model: 'qwen3.5:9b',
            reasoningEffort: 'none',
          }),
        )
        .overrideProvider(LLM_OPTIONS)
        .useValue(llmOptions),
    );
    ({ http, prisma } = testApp);
  });

  afterAll(async () => {
    await testApp.close();
    await llmServer.stop();
  });

  beforeEach(async () => {
    llmServer.reset();
    await resetDatabase(prisma);
    cookie = await loginAs(http, await createTestUser(prisma, 'Alice'));
    const created = await request(http)
      .post('/api/conversations')
      .set('Cookie', cookie)
      .expect(201);
    conversationId = (created.body as { id: string }).id;
  });

  /** The call is recorded once the answer has ended, a moment after the stream closes. */
  async function recordedCall() {
    return vi.waitFor(async () => prisma.llmCall.findFirstOrThrow());
  }

  async function send(content: string) {
    const response = await request(http)
      .post(`/api/conversations/${conversationId}/messages`)
      .set('Cookie', cookie)
      .send({ content })
      .expect(200);
    return parseSse(response.text);
  }

  it('answers with the text of the model server and stores the usage it reports', async () => {
    llmServer.handler = (_request, response) => {
      replyJson(
        response,
        200,
        completion('Bonjour !', { prompt_tokens: 29, completion_tokens: 3 }),
      );
    };

    const events = await send('Dis bonjour');

    expect(events.map((event) => event.type)).toEqual(['start', 'delta', 'done']);
    expect(eventsOfType(events, 'delta')[0]?.content).toBe('Bonjour !');
    const assistant = await prisma.message.findFirstOrThrow({ where: { role: 'ASSISTANT' } });
    expect(assistant).toMatchObject({
      content: 'Bonjour !',
      promptTokens: 29,
      completionTokens: 3,
      tokensEstimated: false,
      interrupted: false,
    });
  });

  it('estimates the usage, and says so, when the server reports none', async () => {
    llmServer.handler = (_request, response) => {
      replyJson(response, 200, completion('Bonjour !', null));
    };

    await send('Dis bonjour');

    const assistant = await prisma.message.findFirstOrThrow({ where: { role: 'ASSISTANT' } });
    expect(assistant.tokensEstimated).toBe(true);
  });

  it('sends the whole history to the model server, with the roles as they are', async () => {
    await send('first');
    await send('second');

    const { messages } = llmServer.lastBody as { messages: { role: string; content: string }[] };
    expect(messages.map(({ role }) => role)).toEqual(['user', 'assistant', 'user']);
    expect(messages.map(({ content }) => content)).toEqual(['first', 'Hello', 'second']);
  });

  it('keeps the reasoning of the model out of the answer and of the history', async () => {
    llmServer.handler = (_request, response) => {
      replyJson(
        response,
        200,
        completion('Bonjour !', undefined, { reasoning: 'The user greets me, so I greet back.' }),
      );
    };

    const events = await send('Dis bonjour');
    await send('Merci');

    expect(JSON.stringify(events)).not.toContain('greets me');
    const stored = await prisma.message.findMany();
    expect(JSON.stringify(stored)).not.toContain('greets me');
    expect(JSON.stringify(llmServer.lastBody)).not.toContain('greets me');
  });

  it('records the call with the provider name', async () => {
    await send('Dis bonjour');

    await expect
      .poll(async () => (await prisma.llmCall.findFirst())?.provider)
      .toBe('openai-compatible');
  });

  it('ends with an error event, the user message kept, when the server answers an error', async () => {
    llmServer.handler = (_request, response) => {
      replyJson(response, 500, errorBody('model runner has unexpectedly stopped'));
    };

    const events = await send('Dis bonjour');

    expect(events.map((event) => event.type)).toEqual(['start', 'error']);
    expect(eventsOfType(events, 'error')[0]).toMatchObject({
      code: 'LLM_ERROR',
      assistantMessage: null,
    });
    expect(await prisma.message.count({ where: { role: 'USER' } })).toBe(1);
    expect(await prisma.message.count({ where: { role: 'ASSISTANT' } })).toBe(0);
  });
  describe('failures of the model server', () => {
    afterEach(() => {
      llmOptions.timeoutMs = 5_000;
    });

    async function errorOf(content: string) {
      const events = await send(content);
      expect(events.map((event) => event.type)).toEqual(['start', 'error']);
      return eventsOfType(events, 'error')[0];
    }

    it('says the model does not exist on a 404 about it, and records the code', async () => {
      llmServer.handler = (_request, response) => {
        replyJson(response, 404, errorBody("model 'qwen3.5:9b' not found", 'not_found_error'));
      };

      expect(await errorOf('Dis bonjour')).toMatchObject({
        code: 'LLM_MODEL_NOT_FOUND',
        assistantMessage: null,
      });
      expect(await prisma.message.count({ where: { role: 'USER' } })).toBe(1);
      await expect
        .poll(async () => (await prisma.llmCall.findFirst())?.errorCode)
        .toBe('LLM_MODEL_NOT_FOUND');
    });

    it('says the server is unreachable on a 503', async () => {
      llmServer.handler = (_request, response) => {
        replyJson(response, 503, { error: 'server busy, please try again' });
      };

      expect(await errorOf('Dis bonjour')).toMatchObject({ code: 'LLM_UNAVAILABLE' });
    });

    it('says the server is unreachable when it drops the connection, like a closed tunnel', async () => {
      llmServer.handler = (_request, response) => {
        response.destroy();
      };

      expect(await errorOf('Dis bonjour')).toMatchObject({
        code: 'LLM_UNAVAILABLE',
        assistantMessage: null,
      });
    });

    it('says the model took too long when the server stays silent', async () => {
      llmOptions.timeoutMs = 300;
      llmServer.handler = () => {
        // Never answers.
      };

      expect(await errorOf('Dis bonjour')).toMatchObject({ code: 'LLM_TIMEOUT' });
      await expect.poll(async () => (await prisma.llmCall.findFirst())?.outcome).toBe('TIMEOUT');
      await vi.waitFor(() => {
        expect(llmServer.aborted).toBe(1);
      });
    });

    it('falls back to the generic error on anything else, without the detail', async () => {
      llmServer.handler = (_request, response) => {
        replyJson(response, 401, errorBody('invalid api key sk-secret'));
      };

      const error = await errorOf('Dis bonjour');

      expect(error).toMatchObject({ code: 'LLM_ERROR' });
      expect(JSON.stringify(error)).not.toContain('sk-secret');
    });
  });

  describe('streamed', () => {
    beforeEach(() => {
      llmOptions.stream = true;
    });

    afterEach(() => {
      llmOptions.stream = false;
      llmOptions.timeoutMs = 5_000;
      llmOptions.firstTokenTimeoutMs = undefined;
    });

    describe('a model server that is slow', () => {
      beforeEach(() => {
        // 200 ms of silence are tolerated once the answer has started, 3 s before it does.
        llmOptions.timeoutMs = 200;
        llmOptions.firstTokenTimeoutMs = 3_000;
      });

      it('waits for a first token that is later than the silence limit', async () => {
        llmServer.handler = async (_request, response) => {
          openStream(response);
          // The queue, or a cold start: nothing for 600 ms, three times the silence limit.
          await new Promise((resolve) => setTimeout(resolve, 600));
          response.end(streamedAnswer(['Bonjour', ' !']));
        };

        const events = await send('Dis bonjour');

        expect(events.at(-1)?.type).toBe('done');
        expect(
          eventsOfType(events, 'delta')
            .map((event) => event.content)
            .join(''),
        ).toBe('Bonjour !');
        const call = await recordedCall();
        expect(call.timeToFirstTokenMs).toBeGreaterThanOrEqual(550);
        expect(call.outcome).toBe('COMPLETED');
      });

      it('does not cut a model that reasons for longer than the silence limit', async () => {
        llmServer.handler = async (_request, response) => {
          openStream(response);
          for (let index = 0; index < 8; index += 1) {
            response.write(
              sseEvent({ choices: [{ delta: { reasoning: `step ${String(index)}` } }] }),
            );
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          response.end(streamedAnswer(['Bonjour']));
        };

        const events = await send('Dis bonjour');

        expect(events.at(-1)?.type).toBe('done');
        expect(JSON.stringify(events)).not.toContain('step ');
      });

      it('cuts the answer after the silence limit once it has started, and keeps the start', async () => {
        llmServer.handler = (_request, response) => {
          openStream(response);
          response.write(deltaEvent('Bon'));
          // Then silence: the response stays open.
        };

        const events = await send('Dis bonjour');

        expect(eventsOfType(events, 'error')[0]).toMatchObject({
          code: 'LLM_TIMEOUT',
          assistantMessage: { content: 'Bon', interrupted: true },
        });
        await vi.waitFor(() => {
          expect(llmServer.aborted).toBe(1);
        });
      });

      it('gives up after the first token limit when nothing ever comes', async () => {
        llmOptions.firstTokenTimeoutMs = 400;
        llmServer.handler = (_request, response) => {
          openStream(response);
        };

        const events = await send('Dis bonjour');

        expect(eventsOfType(events, 'error')[0]).toMatchObject({
          code: 'LLM_TIMEOUT',
          assistantMessage: null,
        });
        const call = await recordedCall();
        expect(call.durationMs).toBeGreaterThanOrEqual(350);
      });
    });

    it('relays the pieces as they come and stores the usage of the usage chunk', async () => {
      llmServer.handler = async (_request, response) => {
        openStream(response);
        await writeInPieces(
          response,
          streamedAnswer(['Bon', 'jour', ' !'], { prompt: 19, completion: 12 }),
          13,
        );
        response.end();
      };

      const events = await send('Dis bonjour');

      expect(llmServer.lastBody).toMatchObject({
        stream: true,
        stream_options: { include_usage: true },
        reasoning_effort: 'none',
      });
      expect(
        eventsOfType(events, 'delta')
          .map((event) => event.content)
          .join(''),
      ).toBe('Bonjour !');
      expect(events.at(-1)?.type).toBe('done');
      const assistant = await prisma.message.findFirstOrThrow({ where: { role: 'ASSISTANT' } });
      expect(assistant).toMatchObject({
        content: 'Bonjour !',
        promptTokens: 19,
        completionTokens: 12,
        tokensEstimated: false,
        interrupted: false,
      });
    });

    it('estimates the usage, and says so, when the stream has no usage chunk', async () => {
      llmServer.handler = (_request, response) => {
        openStream(response);
        response.end(streamedAnswer(['Bonjour', ' !'], null));
      };

      await send('Dis bonjour');

      const assistant = await prisma.message.findFirstOrThrow({ where: { role: 'ASSISTANT' } });
      expect(assistant).toMatchObject({ content: 'Bonjour !', tokensEstimated: true });
    });

    it('keeps the part of the answer received when the stream stops before the end', async () => {
      llmServer.handler = (_request, response) => {
        openStream(response);
        response.end(deltaEvent('Bon') + deltaEvent('jour'));
      };

      const events = await send('Dis bonjour');

      const error = eventsOfType(events, 'error')[0];
      expect(error?.code).toBe('LLM_ERROR');
      expect(error?.assistantMessage).toMatchObject({ content: 'Bonjour', interrupted: true });
      const assistant = await prisma.message.findFirstOrThrow({ where: { role: 'ASSISTANT' } });
      expect(assistant).toMatchObject({ content: 'Bonjour', interrupted: true });
    });

    it('answers LLM_UNAVAILABLE when the connection breaks, and keeps the partial answer', async () => {
      llmServer.handler = async (_request, response) => {
        openStream(response);
        response.write(deltaEvent('Bon'));
        await new Promise((resolve) => setTimeout(resolve, 30));
        response.destroy();
      };

      const events = await send('Dis bonjour');

      expect(eventsOfType(events, 'error')[0]).toMatchObject({
        code: 'LLM_UNAVAILABLE',
        assistantMessage: { content: 'Bon', interrupted: true },
      });
    });
  });
});
