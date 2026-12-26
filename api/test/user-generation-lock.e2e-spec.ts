import type { Server } from 'node:http';

import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MESSAGE_RATE_LIMIT_OPTIONS,
  type MessageRateLimitOptions,
} from '../src/chat/message-rate-limiter.js';
import { LLM_OPTIONS, LLM_PROVIDER, type LlmOptions } from '../src/llm/llm.service.js';
import type { LlmChatResult, LlmMessage, LlmProvider } from '../src/llm/llm.types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestUser, loginAs } from './helpers/auth.js';
import { eventsOfType, parseSse } from './helpers/sse.js';
import { createTestApp, resetDatabase, type TestApp } from './helpers/test-app.js';

/** Two messages per minute, to see which refusals use a slot of the rate limit. */
const LIMITS: MessageRateLimitOptions = { max: 2, windowMs: 60_000 };

/** Marker of a message the provider fails on. */
const FAIL = '[fail]';

/** Answers at once, unless `gate` is set: then every answer waits for it. */
class GatedProvider implements LlmProvider {
  readonly name = 'gated';
  calls = 0;
  gate: Promise<void> | undefined;

  async chat(messages: LlmMessage[]): Promise<LlmChatResult> {
    this.calls += 1;
    await this.gate;
    if (messages.at(-1)?.content.includes(FAIL)) throw new Error('boom');
    return { text: 'ok', usage: undefined };
  }
}

describe('One generation at a time per user (e2e)', () => {
  const provider = new GatedProvider();
  let testApp: TestApp;
  let http: Server;
  let prisma: PrismaService;
  let alice: string;
  let aliceConversations: string[];
  let release: () => void;

  beforeAll(async () => {
    testApp = await createTestApp((builder) =>
      builder
        .overrideProvider(MESSAGE_RATE_LIMIT_OPTIONS)
        .useValue(LIMITS)
        .overrideProvider(LLM_PROVIDER)
        .useValue(provider)
        .overrideProvider(LLM_OPTIONS)
        .useValue({ stream: false, timeoutMs: 5_000 } satisfies LlmOptions),
    );
    ({ http, prisma } = testApp);
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    provider.calls = 0;
    provider.gate = undefined;
    release = () => undefined;
    alice = await loginAs(http, await createTestUser(prisma, 'Alice'));
    aliceConversations = [await createConversation(alice), await createConversation(alice)];
  });

  afterEach(() => {
    // Also after a failed assertion: a held answer would never end.
    release();
  });

  /** From now on, answers wait until `release` is called. */
  function holdAnswers(): void {
    provider.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  }

  async function createConversation(cookie: string): Promise<string> {
    const response = await request(http)
      .post('/api/conversations')
      .set('Cookie', cookie)
      .expect(201);
    return (response.body as { id: string }).id;
  }

  function send(content: string, conversationId: string, cookie = alice) {
    return request(http)
      .post(`/api/conversations/${conversationId}/messages`)
      .set('Cookie', cookie)
      .send({ content });
  }

  /**
   * Starts an answer that stays in progress until `release`, and waits for it to begin. `done`
   * settles with its response, once it is over.
   */
  async function startHeldAnswer(conversationId: string, cookie = alice) {
    holdAnswers();
    const callsBefore = provider.calls;
    // supertest requests are lazy: `then` actually sends this one, without awaiting it.
    const pending = send('first', conversationId, cookie).then((response) => response);
    await vi.waitFor(() => {
      expect(provider.calls).toBe(callsBefore + 1);
    });
    return { done: pending };
  }

  async function storedMessageCount(conversationId: string): Promise<number> {
    return prisma.message.count({ where: { conversationId } });
  }

  it('answers 409 USER_BUSY to a message for another conversation of the same user', async () => {
    const held = await startHeldAnswer(aliceConversations[0] ?? '');

    const response = await send('second', aliceConversations[1] ?? '').expect(409);

    expect(response.body).toMatchObject({
      statusCode: 409,
      code: 'USER_BUSY',
      message: 'An answer is already being generated in another conversation',
    });
    expect(await storedMessageCount(aliceConversations[1] ?? '')).toBe(0);
    release();
    expect((await held.done).status).toBe(200);
  });

  it('keeps answering CONVERSATION_BUSY for the conversation that is generating', async () => {
    const held = await startHeldAnswer(aliceConversations[0] ?? '');

    const response = await send('again', aliceConversations[0] ?? '').expect(409);

    expect(response.body).toMatchObject({ statusCode: 409, code: 'CONVERSATION_BUSY' });
    release();
    await held.done;
  });

  it('does not block another user', async () => {
    const bob = await loginAs(http, await createTestUser(prisma, 'Bob'));
    const bobConversation = await createConversation(bob);
    const held = await startHeldAnswer(aliceConversations[0] ?? '');

    // Bob's answer waits for the gate too: release it once Bob's request has been accepted.
    const bobs = send('hello', bobConversation, bob).then((response) => response);
    await vi.waitFor(() => {
      expect(provider.calls).toBe(2);
    });
    release();

    expect((await bobs).status).toBe(200);
    expect((await held.done).status).toBe(200);
  });

  it('lets the user start another conversation once the answer is over', async () => {
    await send('first', aliceConversations[0] ?? '').expect(200);

    await send('second', aliceConversations[1] ?? '').expect(200);
  });

  it('lets the user write again after an answer that failed', async () => {
    const response = await send(`${FAIL} please`, aliceConversations[0] ?? '').expect(200);
    expect(eventsOfType(parseSse(response.text), 'error')[0]?.code).toBe('LLM_ERROR');

    await send('second', aliceConversations[1] ?? '').expect(200);
  });

  it('lets the user write again after leaving in the middle of an answer', async () => {
    holdAnswers();
    const aborted = send('first', aliceConversations[0] ?? '');
    aborted.end(() => undefined);
    await vi.waitFor(() => {
      expect(provider.calls).toBe(1);
    });

    aborted.abort();
    // The answer that was held stays held; the next ones are not.
    provider.gate = undefined;

    // The lock goes when the API has noticed the departure and ended the generation.
    await vi.waitFor(async () => {
      const status = (await send('second', aliceConversations[1] ?? '')).status;
      expect(status).toBe(200);
    });
  });

  it('does not keep the lock when the rate limit refuses the message', async () => {
    await send('one', aliceConversations[0] ?? '').expect(200);
    await send('two', aliceConversations[0] ?? '').expect(200);

    await send('three', aliceConversations[0] ?? '').expect(429);
    // A leaked lock would turn the next refusals into 409.
    await send('four', aliceConversations[1] ?? '').expect(429);
    await send('five', aliceConversations[0] ?? '').expect(429);
  });

  it('does not use a slot of the rate limit for a message refused with 409', async () => {
    const held = await startHeldAnswer(aliceConversations[0] ?? '');
    await send('refused', aliceConversations[1] ?? '').expect(409);
    await send('refused again', aliceConversations[0] ?? '').expect(409);
    release();
    await held.done;

    // Two slots in all: the held answer took one, the refusals none.
    await send('second', aliceConversations[1] ?? '').expect(200);
    await send('third', aliceConversations[1] ?? '').expect(429);
  });

  it('takes no lock for a conversation that is not the user’s', async () => {
    const bob = await loginAs(http, await createTestUser(prisma, 'Bob'));
    const bobConversation = await createConversation(bob);

    await send('intruder', aliceConversations[0] ?? '', bob).expect(404);

    await send('mine', bobConversation, bob).expect(200);
  });
});
