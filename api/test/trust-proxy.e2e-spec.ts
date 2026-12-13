import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { applyTrustProxy } from '../src/app.setup.js';
import { IpProbeModule } from './helpers/ip-probe.js';
import { createTestApp, type TestApp } from './helpers/test-app.js';

/** The address `req.ip` resolves to for a request, given the headers a client sent. */
async function resolvedIp(
  http: Server,
  headers: Record<string, string> = {},
  path = '/test-ip/probe',
): Promise<string | undefined> {
  const response = await request(http).get(path).set(headers).expect(200);
  return (response.body as { ip?: string }).ip;
}

describe('Client address behind the reverse proxy (e2e)', () => {
  describe('with the application configuration (TRUST_PROXY=1, as Nginx in Compose)', () => {
    let testApp: TestApp;

    beforeAll(async () => {
      testApp = await createTestApp((builder) => builder, [IpProbeModule]);
    });

    afterAll(async () => {
      await testApp.close();
    });

    it('takes the address Nginx appended to X-Forwarded-For', async () => {
      expect(
        await resolvedIp(testApp.http, { 'X-Forwarded-For': '203.0.113.7' }, '/api/test-ip/probe'),
      ).toBe('203.0.113.7');
    });

    it('ignores what the client itself put in X-Forwarded-For', async () => {
      // Nginx turns the client's `6.6.6.6` into `6.6.6.6, <address it saw>`.
      const ip = await resolvedIp(
        testApp.http,
        { 'X-Forwarded-For': '6.6.6.6, 203.0.113.7' },
        '/api/test-ip/probe',
      );
      expect(ip).toBe('203.0.113.7');
    });

    it('falls back to the socket address without the header', async () => {
      expect(await resolvedIp(testApp.http, {}, '/api/test-ip/probe')).toMatch(
        /127\.0\.0\.1$|^::1$/,
      );
    });
  });

  describe('applyTrustProxy', () => {
    let app: INestApplication;
    let http: Server;

    /** A bare app with the probe route, trusting `hops` proxies. */
    async function startWith(hops: number): Promise<void> {
      const moduleRef = await Test.createTestingModule({ imports: [IpProbeModule] }).compile();
      app = moduleRef.createNestApplication();
      applyTrustProxy(app, hops);
      await app.init();
      http = app.getHttpServer() as Server;
    }

    afterEach(async () => {
      await app.close();
    });

    it('ignores X-Forwarded-For entirely with 0 hops', async () => {
      await startWith(0);
      expect(await resolvedIp(http, { 'X-Forwarded-For': '203.0.113.7' })).toMatch(
        /127\.0\.0\.1$|^::1$/,
      );
    });

    it('counts two hops from the right: the client sits behind two proxies', async () => {
      await startWith(2);
      // HTTPS proxy saw 203.0.113.7 and Nginx appended the HTTPS proxy's own address.
      const ip = await resolvedIp(http, { 'X-Forwarded-For': '6.6.6.6, 203.0.113.7, 10.0.0.2' });
      expect(ip).toBe('203.0.113.7');
    });
  });
});
