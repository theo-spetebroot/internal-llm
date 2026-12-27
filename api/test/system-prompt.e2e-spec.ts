import type { Server } from 'node:http';

import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { LLM_PROVIDER } from '../src/llm/llm.service.js';
import type { LlmChatResult, LlmMessage, LlmProvider } from '../src/llm/llm.types.js';
import { DEFAULT_SYSTEM_PROMPT } from '../src/llm/system-prompt.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestUser, loginAs } from './helpers/auth.js';
import { createTestApp, resetDatabase, type TestApp } from './helpers/test-app.js';

/** Answers at once and keeps what it received. */
class RecordingProvider implements LlmProvider {
  readonly name = 'recording';
  readonly calls: LlmMessage[][] = [];

  chat(messages: LlmMessage[]): Promise<LlmChatResult> {
    this.calls.push(messages);
    return Promise.resolve({ text: 'ok' });
  }
}

// The options of the LLM come from the real module here, as in production: the test
// environment sets no system prompt.
describe('System prompt (e2e)', () => {
  const provider = new RecordingProvider();
  let testApp: TestApp;
  let http: Server;
  let prisma: PrismaService;
  let cookie: string;

  beforeAll(async () => {
    testApp = await createTestApp((builder) =>
      builder.overrideProvider(LLM_PROVIDER).useValue(provider),
    );
    ({ http, prisma } = testApp);
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    provider.calls.length = 0;
    cookie = await loginAs(http, await createTestUser(prisma, 'Alice'));
  });

  it('sends the default system prompt first when none is configured, and does not store it', async () => {
    const created = await request(http).post('/api/conversations').set('Cookie', cookie);
    const id = (created.body as { id: string }).id;

    await request(http)
      .post(`/api/conversations/${id}/messages`)
      .set('Cookie', cookie)
      .send({ content: 'Bonjour' })
      .expect(200);

    expect(provider.calls[0]).toEqual([
      { role: 'system', content: DEFAULT_SYSTEM_PROMPT },
      { role: 'user', content: 'Bonjour' },
    ]);
    const stored = await prisma.message.findMany({ where: { conversationId: id } });
    expect(stored.map((message) => message.role)).toEqual(['USER', 'ASSISTANT']);
  });
});
