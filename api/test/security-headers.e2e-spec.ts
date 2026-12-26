import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request, { type Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { APP_FACTORY_OPTIONS, configureApp } from '../src/app.setup.js';
import { AppModule } from '../src/app.module.js';
import { LLM_OPTIONS, LLM_PROVIDER, type LlmOptions } from '../src/llm/llm.service.js';
import type { LlmChatResult, LlmProvider } from '../src/llm/llm.types.js';
import { SWAGGER_PATH, setupSwagger } from '../src/openapi/openapi.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestUser, loginAs } from './helpers/auth.js';
import { resetDatabase } from './helpers/test-app.js';

/** Answers at once: this suite looks at headers, not at answers. */
class InstantProvider implements LlmProvider {
  readonly name = 'instant';

  chat(): Promise<LlmChatResult> {
    return Promise.resolve({ text: 'ok', usage: undefined });
  }
}

/** The headers every response of the API must carry, whatever it answers. */
const EXPECTED_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'origin-agent-cluster': '?1',
  'x-dns-prefetch-control': 'off',
  'x-download-options': 'noopen',
  'x-permitted-cross-domain-policies': 'none',
  'x-xss-protection': '0',
};

/** Headers the API leaves to others, or must never send. */
const ABSENT_HEADERS = ['x-powered-by', 'content-security-policy', 'strict-transport-security'];

function expectSecurityHeaders(response: Response): void {
  expect(response.headers).toMatchObject(EXPECTED_HEADERS);
  for (const name of ABSENT_HEADERS) expect(response.headers, name).not.toHaveProperty(name);
}

describe('Security headers (e2e)', () => {
  let app: INestApplication;
  let http: Server;
  let prisma: PrismaService;
  let cookie: string;

  // Built here rather than with createTestApp: the Swagger UI is set up like main.ts does,
  // after configureApp and before the application starts.
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(LLM_PROVIDER)
      .useValue(new InstantProvider())
      .overrideProvider(LLM_OPTIONS)
      .useValue({ stream: false, timeoutMs: 5_000 } satisfies LlmOptions)
      .compile();
    app = moduleRef.createNestApplication(APP_FACTORY_OPTIONS);
    configureApp(app);
    setupSwagger(app);
    await app.init();
    http = app.getHttpServer() as Server;
    prisma = app.get(PrismaService);

    await resetDatabase(prisma);
    cookie = await loginAs(http, await createTestUser(prisma, 'Alice'));
  });

  afterAll(async () => {
    await app.close();
  });

  describe('API responses', () => {
    it('are set on a successful JSON answer', async () => {
      const response = await request(http).get('/api/auth/me').set('Cookie', cookie).expect(200);

      expect(response.headers['content-type']).toMatch(/application\/json/);
      expectSecurityHeaders(response);
    });

    it('are set on a refusal (401)', async () => {
      expectSecurityHeaders(await request(http).get('/api/auth/me').expect(401));
    });

    it('are set on an unknown route (404)', async () => {
      expectSecurityHeaders(await request(http).get('/api/nope').expect(404));
    });

    it('are set on a malformed request (400)', async () => {
      expectSecurityHeaders(await request(http).post('/api/auth/login').send({}).expect(400));
    });

    it('are set on a login, which also sets the session cookie', async () => {
      const response = await request(http)
        .post('/api/auth/login')
        .send({ email: 'nobody@example.com', password: 'wrong' })
        .expect(401);

      expectSecurityHeaders(response);
    });

    it('are set on a Server-Sent Events stream', async () => {
      const created = await request(http).post('/api/conversations').set('Cookie', cookie);
      const { id } = created.body as { id: string };

      const response = await request(http)
        .post(`/api/conversations/${id}/messages`)
        .set('Cookie', cookie)
        .send({ content: 'Hello' })
        .expect(200);

      expect(response.headers['content-type']).toMatch(/text\/event-stream/);
      // The stream's own headers are still there next to them.
      expect(response.headers['cache-control']).toBe('no-cache, no-transform');
      expectSecurityHeaders(response);
    });
  });

  describe('Swagger UI', () => {
    it('is served with the same headers, without a policy that would block its inline script', async () => {
      const response = await request(http).get(`/${SWAGGER_PATH}`).expect(200);

      expect(response.headers['content-type']).toMatch(/text\/html/);
      expect(response.text).toContain('swagger-ui');
      expectSecurityHeaders(response);
    });

    it('serves the assets the page needs', async () => {
      const bundle = await request(http).get(`/${SWAGGER_PATH}/swagger-ui-bundle.js`).expect(200);
      const styles = await request(http).get(`/${SWAGGER_PATH}/swagger-ui.css`).expect(200);

      expect(bundle.headers['content-type']).toMatch(/javascript/);
      expect(styles.headers['content-type']).toMatch(/text\/css/);
      expectSecurityHeaders(bundle);
    });

    it('serves the OpenAPI document it displays', async () => {
      const response = await request(http).get(`/${SWAGGER_PATH}-json`).expect(200);

      expect(response.body).toMatchObject({
        openapi: expect.stringMatching(/^3\./) as unknown,
        info: { title: 'internal-llm API' },
      });
      expectSecurityHeaders(response);
    });
  });
});
