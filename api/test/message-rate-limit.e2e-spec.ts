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
import { createTestApp, resetDatabase, type TestApp } from './helpers/test-app.js';

const LIMITS: MessageRateLimitOptions = { max: 3, windowMs: 60_000 };

/** Answers at once, and can hold the next answers back to keep a conversation busy. */
class InstantProvider implements LlmProvider {
  readonly name = 'instant';
  calls = 0;
  /** While set, answers wait for it. */
  gate: Promise<void> | undefined;

  async chat(_messages: LlmMessage[]): Promise<LlmChatResult> {
    this.calls += 1;
    await this.gate;
    return { text: 'ok', usage: undefined };
  }
}

describe('Message rate limit (e2e)', () => {
  const provider = new InstantProvider();
  let testApp: TestApp;
  let http: Server;
  let prisma: PrismaService;
  let alice: string;
  let aliceConversation: string;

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
    alice = await loginAs(http, await createTestUser(prisma, 'Alice'));
    aliceConversation = await createConversation(alice);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function createConversation(cookie: string): Promise<string> {
    const response = await request(http)
      .post('/api/conversations')
      .set('Cookie', cookie)
      .expect(201);
    return (response.body as { id: string }).id;
  }

  function send(content: string, cookie = alice, conversationId = aliceConversation) {
    return request(http)
      .post(`/api/conversations/${conversationId}/messages`)
      .set('Cookie', cookie)
      .send({ content });
  }

  async function sendTimes(count: number, cookie = alice, conversationId = aliceConversation) {
    for (let i = 0; i < count; i += 1) {
      await send(`message ${String(i)}`, cookie, conversationId).expect(200);
    }
  }

  async function storedMessageCount(): Promise<number> {
    return prisma.message.count();
  }

  it('answers 429 with Retry-After on the first message past the limit', async () => {
    await sendTimes(3);

    const response = await send('one too many').expect(429);

    const retryAfter = Number(response.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(response.body).toMatchObject({ statusCode: 429 });
  });

  it('answers a regular JSON error: no stream is opened', async () => {
    await sendTimes(3);

    const response = await send('one too many').expect(429);

    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.text).not.toContain('event:');
  });

  it('saves nothing and starts no generation for a refused message', async () => {
    await sendTimes(3);
    const before = { messages: await storedMessageCount(), calls: provider.calls };

    await send('one too many').expect(429);
    await send('and another').expect(429);

    expect(await storedMessageCount()).toBe(before.messages);
    expect(provider.calls).toBe(before.calls);
  });

  it('does not block another user', async () => {
    const bob = await loginAs(http, await createTestUser(prisma, 'Bob'));
    const bobConversation = await createConversation(bob);
    await sendTimes(3);
    await send('one too many').expect(429);

    await sendTimes(3, bob, bobConversation);
    await send('still blocked').expect(429);
  });

  it('counts the messages of a user across all their conversations', async () => {
    const other = await createConversation(alice);
    await sendTimes(2);
    await sendTimes(1, alice, other);

    await send('one too many', alice, other).expect(429);
    await send('one too many').expect(429);
  });

  it('lets the user send again once the window has passed', async () => {
    // Only the clock is faked: the connections stay real.
    vi.useFakeTimers({ toFake: ['Date'] });
    await sendTimes(3);
    await send('one too many').expect(429);

    vi.advanceTimersByTime(LIMITS.windowMs + 1000);

    await send('back again').expect(200);
  });

  it('counts only the message that starts a generation when several arrive at the same time', async () => {
    // A user has one answer at a time: of messages sent together in several conversations, one
    // starts a generation (and takes a slot), the others are refused with 409 and take none.
    let release: () => void = () => undefined;
    provider.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const conversations = await Promise.all(
      Array.from({ length: 8 }, () => createConversation(alice)),
    );
    const responses = Promise.all(conversations.map((id) => send('at once', alice, id)));
    await vi.waitFor(() => {
      expect(provider.calls).toBe(1);
    });
    release();

    const statuses = (await responses).map((response) => response.status);

    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    expect(statuses.filter((status) => status === 409)).toHaveLength(7);
    expect(provider.calls).toBe(1);
    // The slot of the message that went through is the only one used.
    await sendTimes(2);
    await send('one too many').expect(429);
  });

  describe('what takes no slot', () => {
    it('does not count a message for a conversation that is not the user’s', async () => {
      const bob = await loginAs(http, await createTestUser(prisma, 'Bob'));
      const bobConversation = await createConversation(bob);

      for (let i = 0; i < 5; i += 1) {
        await send('not yours', bob, aliceConversation).expect(404);
      }

      await sendTimes(3, bob, bobConversation);
    });

    it('does not count a malformed message', async () => {
      for (let i = 0; i < 5; i += 1) await send('').expect(400);

      await sendTimes(3);
    });

    it('does not count a message refused because the conversation is busy', async () => {
      let release: () => void = () => undefined;
      provider.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const first = send('first').then((response) => response);
      await vi.waitFor(() => {
        expect(provider.calls).toBe(1);
      });

      await send('second').expect(409);
      await send('third').expect(409);
      release();
      expect((await first).status).toBe(200);

      // Only the first message was counted: two more fit, the next one does not.
      await send('fourth').expect(200);
      await send('fifth').expect(200);
      await send('sixth').expect(429);
    });

    it('frees the conversation when a message is refused', async () => {
      await sendTimes(3);
      await send('refused').expect(429);

      vi.useFakeTimers({ toFake: ['Date'] });
      vi.advanceTimersByTime(LIMITS.windowMs + 1000);

      // A lock left behind by the refused message would answer 409 here.
      await send('accepted').expect(200);
    });
  });
});
