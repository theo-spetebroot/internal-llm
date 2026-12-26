import type { Server } from 'node:http';

import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { LLM_OPTIONS, LLM_PROVIDER, type LlmOptions } from '../src/llm/llm.service.js';
import { OpenAiCompatibleProvider } from '../src/llm/providers/openai-compatible.provider.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestUser, loginAs } from './helpers/auth.js';
import { completion, errorBody, FakeLlmServer, replyJson } from './helpers/fake-llm-server.js';
import { eventsOfType, parseSse } from './helpers/sse.js';
import { createTestApp, resetDatabase, type TestApp } from './helpers/test-app.js';

const llmServer = new FakeLlmServer();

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
        .useValue(new OpenAiCompatibleProvider({ baseUrl: llmServer.baseUrl, model: 'qwen3.5:9b' }))
        .overrideProvider(LLM_OPTIONS)
        .useValue({ stream: false, timeoutMs: 5_000 } satisfies LlmOptions),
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
});
