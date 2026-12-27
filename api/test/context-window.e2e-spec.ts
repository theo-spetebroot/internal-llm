import type { Server } from 'node:http';

import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  MESSAGE_RATE_LIMIT_OPTIONS,
  type MessageRateLimitOptions,
} from '../src/chat/message-rate-limiter.js';
import { LLM_OPTIONS, LLM_PROVIDER, type LlmOptions } from '../src/llm/llm.service.js';
import type { LlmChatResult, LlmMessage, LlmProvider, LlmUsage } from '../src/llm/llm.types.js';
import { LOG_STREAM } from '../src/logging/logging.module.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestUser, loginAs } from './helpers/auth.js';
import { LogCapture } from './helpers/log-capture.js';
import { parseSse } from './helpers/sse.js';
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
  const logs = new LogCapture();
  let testApp: TestApp;
  let http: Server;
  let prisma: PrismaService;
  let cookie: string;
  let conversationId: string;

  beforeAll(async () => {
    testApp = await createTestApp((builder) =>
      builder
        .overrideProvider(LOG_STREAM)
        .useValue(logs)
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
    logs.clear();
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

  async function stored() {
    return prisma.message.findMany({
      where: { conversationId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  const contents = (messages: { content: string }[] | undefined) =>
    messages?.map(({ content }) => content);

  describe('the history sent to the model', () => {
    it('is whole while the conversation is short', async () => {
      await send('q1').expect(200);
      await send('q2').expect(200);

      expect(contents(provider.calls[1])).toEqual(['q1', 'ok', 'q2']);
      expect((await stored()).map((message) => message.excludedMessages)).toEqual([
        0,
        null,
        0,
        null,
      ]);
      expect(logs.text).not.toContain('History truncated');
    });

    it('loses its oldest messages once the conversation is long, and starts with a question', async () => {
      await send('q1').expect(200);
      await send('q2').expect(200);
      // Four messages of 9 tokens fit in 40, the first of them being an answer: three are left.
      await send('q3').expect(200);
      await send('q4').expect(200);

      expect(contents(provider.calls[2])).toEqual(['q2', 'ok', 'q3']);
      expect(contents(provider.calls[3])).toEqual(['q3', 'ok', 'q4']);
      // The stored conversation is untouched.
      const messages = await stored();
      expect(contents(messages)).toEqual(['q1', 'ok', 'q2', 'ok', 'q3', 'ok', 'q4', 'ok']);
      const questions = messages.filter((message) => message.role === 'USER');
      expect(questions.map((message) => message.excludedMessages)).toEqual([0, 0, 2, 4]);
    });

    it('is described to the client, in the stream and when the conversation is read again', async () => {
      await send('q1').expect(200);
      await send('q2').expect(200);
      const response = await send('q3').expect(200);

      const [start] = parseSse(response.text);
      expect(start).toMatchObject({
        type: 'start',
        userMessage: { content: 'q3', excludedMessages: 2 },
      });
      const detail = await request(http)
        .get(`/api/conversations/${conversationId}`)
        .set('Cookie', cookie)
        .expect(200);
      const { messages } = detail.body as { messages: { excludedMessages: number | null }[] };
      expect(messages.map((message) => message.excludedMessages)).toEqual([
        0,
        null,
        0,
        null,
        2,
        null,
      ]);
    });

    it('logs how much was left out, never the text', async () => {
      await send('secret 1').expect(200);
      await send('q2').expect(200);
      logs.clear();
      await send('q3').expect(200);

      const lines = logs.records.filter((record) => record.msg?.startsWith('History truncated'));
      expect(lines).toHaveLength(1);
      // "secret 1" is 2 tokens, 3 with the margin, plus 8 for the message; "ok" is 9.
      expect(lines[0]?.msg).toBe(
        'History truncated: 2 messages left out (about 20 tokens), 3 sent',
      );
      expect(lines[0]?.requestId).toEqual(expect.any(String));
      expect(logs.text).not.toContain('secret');
    });

    it('is shorter when the model server reported more tokens than estimated', async () => {
      const question = 'x'.repeat(20);
      await send(question).expect(200);
      await send('q2').expect(200);
      expect(contents(provider.calls[1])).toEqual([question, 'ok', 'q2']);

      // Same exchange, but the server counts 4 tokens for each one estimated.
      await prisma.message.deleteMany({ where: { conversationId } });
      provider.usage = { promptTokens: 8 + 5 * 4, completionTokens: 1 };
      await send(question).expect(200);
      await send('q2').expect(200);
      expect(contents(provider.calls[3])).toEqual(['q2']);
    });
  });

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
