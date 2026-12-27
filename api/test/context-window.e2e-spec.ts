import type { Server } from 'node:http';

import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  MESSAGE_RATE_LIMIT_OPTIONS,
  type MessageRateLimitOptions,
} from '../src/chat/message-rate-limiter.js';
import { LLM_OPTIONS, LLM_PROVIDER, type LlmOptions } from '../src/llm/llm.service.js';
import type { LlmChatResult, LlmMessage, LlmProvider, LlmUsage } from '../src/llm/llm.types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestUser, loginAs } from './helpers/auth.js';
import { createTestApp, resetDatabase, type TestApp } from './helpers/test-app.js';

/**
 * Leaves 40 tokens to the conversation. A message of 1 to 4 characters takes 9 of them (1 token
 * plus the overhead of a message), one of 100 characters 41: too much, even alone.
 */
const LLM: LlmOptions = {
  stream: false,
  timeoutMs: 5_000,
  contextTokens: 60,
  answerReserveTokens: 20,
};
const LIMITS: MessageRateLimitOptions = { max: 5, windowMs: 60_000 };
const TOO_LONG = 'x'.repeat(100);

/** Answers "ok" at once and keeps what it received. */
class RecordingProvider implements LlmProvider {
  readonly name = 'recording';
  readonly calls: LlmMessage[][] = [];
  usage: LlmUsage | undefined;

  chat(messages: LlmMessage[]): Promise<LlmChatResult> {
    this.calls.push(messages);
    return Promise.resolve({ text: 'ok', usage: this.usage });
  }
}

describe('Context window (e2e)', () => {
  const provider = new RecordingProvider();
  let testApp: TestApp;
  let http: Server;
  let prisma: PrismaService;
  let cookie: string;
  let conversationId: string;

  beforeAll(async () => {
    testApp = await createTestApp((builder) =>
      builder
        .overrideProvider(LLM_PROVIDER)
        .useValue(provider)
        .overrideProvider(LLM_OPTIONS)
        .useValue(LLM)
        .overrideProvider(MESSAGE_RATE_LIMIT_OPTIONS)
        .useValue(LIMITS),
    );
    ({ http, prisma } = testApp);
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    provider.calls.length = 0;
    provider.usage = undefined;
    cookie = await loginAs(http, await createTestUser(prisma, 'Alice'));
    const response = await request(http)
      .post('/api/conversations')
      .set('Cookie', cookie)
      .expect(201);
    conversationId = (response.body as { id: string }).id;
  });

  function send(content: string) {
    return request(http)
      .post(`/api/conversations/${conversationId}/messages`)
      .set('Cookie', cookie)
      .send({ content });
  }

  describe('a message that does not fit alone', () => {
    it('is refused with its own code, without calling the model nor saving anything', async () => {
      const response = await send(TOO_LONG).expect(400);

      expect(response.headers['content-type']).toMatch(/application\/json/);
      expect(response.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: 'The message does not fit in the context window of the model',
        code: 'MESSAGE_EXCEEDS_CONTEXT',
      });
      expect(provider.calls).toEqual([]);
      expect(await prisma.message.count()).toBe(0);
      expect(await prisma.llmCall.count()).toBe(0);
    });

    it('leaves the conversation, the user and the rate limit free for the next one', async () => {
      for (let i = 0; i < LIMITS.max + 1; i += 1) await send(TOO_LONG).expect(400);

      await send('Hi').expect(200);
      expect(provider.calls).toEqual([[{ role: 'user', content: 'Hi' }]]);
    });
  });
});
