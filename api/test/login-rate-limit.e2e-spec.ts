import type { Server } from 'node:http';

import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  LOGIN_RATE_LIMIT_OPTIONS,
  type LoginRateLimitOptions,
} from '../src/auth/login-rate-limiter.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestUser, getSetCookies, type TestUser } from './helpers/auth.js';
import { createTestApp, resetDatabase, type TestApp } from './helpers/test-app.js';

const LIMITS: LoginRateLimitOptions = { emailMax: 5, ipMax: 8, windowMs: 60_000 };
const WRONG_PASSWORD = 'not-the-password';

describe('Login rate limit (e2e)', () => {
  let testApp: TestApp;
  let http: Server;
  let prisma: PrismaService;
  let alice: TestUser;

  /** Every test uses its own client address, so that they never share a counter. */
  let addressCounter = 0;
  let ip: string;

  beforeAll(async () => {
    testApp = await createTestApp((builder) =>
      builder.overrideProvider(LOGIN_RATE_LIMIT_OPTIONS).useValue(LIMITS),
    );
    ({ http, prisma } = testApp);
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    alice = await createTestUser(prisma, 'Alice');
    addressCounter += 1;
    ip = `203.0.113.${String(addressCounter)}`;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** One login attempt, as Nginx would forward it from the client at `from`. */
  function attempt(email: string, password: string, from = ip): request.Test {
    return request(http)
      .post('/api/auth/login')
      .set('X-Forwarded-For', from)
      .send({ email, password });
  }

  async function failTimes(count: number, email = alice.email, from = ip): Promise<void> {
    for (let i = 0; i < count; i += 1) {
      await attempt(email, WRONG_PASSWORD, from).expect(401);
    }
  }

  describe('per e-mail limit', () => {
    it('answers 429 with Retry-After on the 6th attempt', async () => {
      await failTimes(5);

      const response = await attempt(alice.email, WRONG_PASSWORD).expect(429);

      const retryAfter = Number(response.headers['retry-after']);
      expect(Number.isInteger(retryAfter)).toBe(true);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(60);
      expect(response.body).toMatchObject({ statusCode: 429 });
      expect(getSetCookies(response.headers)).toHaveLength(0);
    });

    it('checks nothing while blocked: the correct password gets 429 too', async () => {
      await failTimes(5);

      const response = await attempt(alice.email, alice.password).expect(429);

      expect(getSetCookies(response.headers)).toHaveLength(0);
    });

    it('does not block another e-mail address', async () => {
      const bob = await createTestUser(prisma, 'Bob');
      await failTimes(5);
      await attempt(alice.email, WRONG_PASSWORD).expect(429);

      await attempt(bob.email, bob.password).expect(200);
    });

    it('counts an e-mail once, however it is written', async () => {
      await attempt(alice.email.toUpperCase(), WRONG_PASSWORD).expect(401);
      await attempt(`  ${alice.email} `, WRONG_PASSWORD).expect(401);
      await attempt(alice.email.toUpperCase(), WRONG_PASSWORD).expect(401);
      await attempt(alice.email, WRONG_PASSWORD).expect(401);
      await attempt(`  ${alice.email.toUpperCase()}`, WRONG_PASSWORD).expect(401);

      await attempt(alice.email, WRONG_PASSWORD).expect(429);
    });

    it('limits an unknown e-mail like a real one, so that it reveals nothing', async () => {
      await failTimes(5, 'nobody@example.com');

      await attempt('nobody@example.com', WRONG_PASSWORD).expect(429);
    });

    it('lets the user in again once the window has passed', async () => {
      // Only the clock is faked: the connections and the password hashing stay real.
      vi.useFakeTimers({ toFake: ['Date'] });
      await failTimes(5);
      await attempt(alice.email, alice.password).expect(429);

      vi.advanceTimersByTime(LIMITS.windowMs + 1000);

      await attempt(alice.email, alice.password).expect(200);
    });

    it('lets exactly the limit through when attempts arrive at the same time', async () => {
      const responses = await Promise.all(
        Array.from({ length: 12 }, () => attempt(alice.email, WRONG_PASSWORD)),
      );

      const statuses = responses.map((response) => response.status);
      expect(statuses.filter((status) => status === 401)).toHaveLength(5);
      expect(statuses.filter((status) => status === 429)).toHaveLength(7);
    });
  });

  describe('valid login', () => {
    it('starts the e-mail afresh instead of using its quota', async () => {
      await failTimes(4);
      await attempt(alice.email, alice.password).expect(200);

      // A full quota again: five more failures are answered 401, the sixth is blocked. They
      // come from another address, so that only the e-mail counter is at play (the first
      // address still holds its 4 failures: a valid login does not clear those).
      const elsewhere = '198.51.100.41';
      await failTimes(5, alice.email, elsewhere);
      await attempt(alice.email, WRONG_PASSWORD, elsewhere).expect(429);
    });

    it('does not use the quota when it comes first', async () => {
      for (let i = 0; i < 10; i += 1) await attempt(alice.email, alice.password).expect(200);
    });

    it('does not free the failures made from the same address', async () => {
      const bob = await createTestUser(prisma, 'Bob');
      // 7 failures on 7 different e-mails: the address is one attempt short of its limit (8).
      for (let i = 0; i < 7; i += 1) {
        await attempt(`victim${String(i)}@example.com`, WRONG_PASSWORD).expect(401);
      }
      // A valid login takes a slot and gives it back; it does not clear the 7 failures.
      await attempt(bob.email, bob.password).expect(200);

      await attempt('victim7@example.com', WRONG_PASSWORD).expect(401);
      await attempt('victim8@example.com', WRONG_PASSWORD).expect(429);
    });
  });

  describe('per address limit', () => {
    it('blocks an address that tries many e-mails, and not the others', async () => {
      for (let i = 0; i < 8; i += 1) {
        await attempt(`user${String(i)}@example.com`, WRONG_PASSWORD).expect(401);
      }

      const blocked = await attempt('another@example.com', WRONG_PASSWORD).expect(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);

      // The same address cannot log in either, but another client can.
      await attempt(alice.email, alice.password).expect(429);
      await attempt(alice.email, alice.password, '198.51.100.7').expect(200);
    });
  });

  describe('client address behind the proxy', () => {
    it('counts each client on its own address, not on the proxy', async () => {
      const first = '198.51.100.21';
      const second = '198.51.100.22';
      for (let i = 0; i < 8; i += 1) {
        await attempt(`user${String(i)}@example.com`, WRONG_PASSWORD, first).expect(401);
      }
      await attempt('another@example.com', WRONG_PASSWORD, first).expect(429);

      await attempt('another@example.com', WRONG_PASSWORD, second).expect(401);
    });

    it('cannot be dodged by forging X-Forwarded-For', async () => {
      const client = '198.51.100.31';
      for (let i = 0; i < 8; i += 1) {
        await attempt(`user${String(i)}@example.com`, WRONG_PASSWORD, client).expect(401);
      }

      // What the client sends is on the left; Nginx appends the address it saw on the right.
      for (const forged of ['1.1.1.1', '2.2.2.2', '3.3.3.3']) {
        await attempt('another@example.com', WRONG_PASSWORD, `${forged}, ${client}`).expect(429);
      }
    });
  });
});
