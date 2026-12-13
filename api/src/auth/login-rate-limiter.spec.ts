import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type LoginAttempt,
  type LoginRateLimitOptions,
  LoginRateLimiter,
  type LoginRateLimitResult,
} from './login-rate-limiter.js';

const WINDOW_MS = 60_000;

function createLimiter(overrides: Partial<LoginRateLimitOptions> = {}): LoginRateLimiter {
  return new LoginRateLimiter({ emailMax: 3, ipMax: 5, windowMs: WINDOW_MS, ...overrides });
}

/** Takes a slot that the test expects to get, and returns the attempt. */
function acquire(limiter: LoginRateLimiter, ip: string, email: string): LoginAttempt {
  const result = limiter.tryAcquire(ip, email);
  if (!result.allowed) throw new Error(`Expected a slot for ${email} from ${ip}`);
  return result.attempt;
}

function blocked(result: LoginRateLimitResult) {
  if (result.allowed) throw new Error('Expected the attempt to be blocked');
  return result;
}

describe('LoginRateLimiter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('per e-mail limit', () => {
    it('lets the configured number of attempts through, then blocks', () => {
      const limiter = createLimiter();
      for (let i = 0; i < 3; i += 1) acquire(limiter, '10.0.0.1', 'alice@example.com');

      const result = blocked(limiter.tryAcquire('10.0.0.1', 'alice@example.com'));
      expect(result.scope).toBe('email');
    });

    it('does not block another e-mail address', () => {
      const limiter = createLimiter();
      for (let i = 0; i < 3; i += 1) acquire(limiter, '10.0.0.1', 'alice@example.com');

      expect(limiter.tryAcquire('10.0.0.1', 'bob@example.com').allowed).toBe(true);
    });

    it('blocks the e-mail whichever address the attempts come from', () => {
      const limiter = createLimiter();
      acquire(limiter, '10.0.0.1', 'alice@example.com');
      acquire(limiter, '10.0.0.2', 'alice@example.com');
      acquire(limiter, '10.0.0.3', 'alice@example.com');

      expect(limiter.tryAcquire('10.0.0.4', 'alice@example.com').allowed).toBe(false);
    });
  });

  describe('per address limit', () => {
    it('blocks an address that tries many e-mails, and only that address', () => {
      const limiter = createLimiter({ ipMax: 4 });
      for (let i = 0; i < 4; i += 1) acquire(limiter, '10.0.0.1', `user${String(i)}@example.com`);

      const result = blocked(limiter.tryAcquire('10.0.0.1', 'fresh@example.com'));
      expect(result.scope).toBe('ip');
      expect(limiter.tryAcquire('10.0.0.2', 'fresh@example.com').allowed).toBe(true);
    });
  });

  describe('window', () => {
    it('lets attempts through again once the window has passed', () => {
      const limiter = createLimiter();
      for (let i = 0; i < 3; i += 1) acquire(limiter, '10.0.0.1', 'alice@example.com');
      expect(limiter.tryAcquire('10.0.0.1', 'alice@example.com').allowed).toBe(false);

      vi.advanceTimersByTime(WINDOW_MS);

      expect(limiter.tryAcquire('10.0.0.1', 'alice@example.com').allowed).toBe(true);
    });

    it('slides: a slot frees up when the oldest attempt leaves the window', () => {
      const limiter = createLimiter({ emailMax: 2 });
      acquire(limiter, '10.0.0.1', 'alice@example.com');
      vi.advanceTimersByTime(30_000);
      acquire(limiter, '10.0.0.1', 'alice@example.com');

      vi.advanceTimersByTime(29_999);
      expect(limiter.tryAcquire('10.0.0.1', 'alice@example.com').allowed).toBe(false);

      vi.advanceTimersByTime(1);
      expect(limiter.tryAcquire('10.0.0.1', 'alice@example.com').allowed).toBe(true);
      // The second attempt is still inside the window: only one slot was free.
      expect(limiter.tryAcquire('10.0.0.1', 'alice@example.com').allowed).toBe(false);
    });
  });

  describe('retry delay', () => {
    it('is the time until the oldest attempt leaves the window, rounded up to the second', () => {
      const limiter = createLimiter({ emailMax: 2 });
      acquire(limiter, '10.0.0.1', 'alice@example.com');
      vi.advanceTimersByTime(10_000);
      acquire(limiter, '10.0.0.1', 'alice@example.com');
      vi.advanceTimersByTime(20_500);

      const result = blocked(limiter.tryAcquire('10.0.0.1', 'alice@example.com'));
      expect(result.retryAfterSeconds).toBe(30); // 29.5 s left on the oldest attempt
    });

    it('is at least one second', () => {
      const limiter = createLimiter({ emailMax: 1 });
      acquire(limiter, '10.0.0.1', 'alice@example.com');
      vi.advanceTimersByTime(WINDOW_MS - 1);

      expect(blocked(limiter.tryAcquire('10.0.0.1', 'alice@example.com')).retryAfterSeconds).toBe(
        1,
      );
    });

    it('is the longest wait when both limits are hit', () => {
      const limiter = createLimiter({ emailMax: 1, ipMax: 2 });
      acquire(limiter, '10.0.0.1', 'bob@example.com');
      vi.advanceTimersByTime(40_000);
      acquire(limiter, '10.0.0.1', 'alice@example.com');

      // E-mail: alice's attempt just made (60 s). Address: bob's attempt, 40 s old (20 s left).
      const result = blocked(limiter.tryAcquire('10.0.0.1', 'alice@example.com'));
      expect(result).toMatchObject({ scope: 'email', retryAfterSeconds: 60 });
    });
  });

  describe('blocked requests', () => {
    it('take no slot: they neither extend the block nor use the other limit', () => {
      const limiter = createLimiter({ emailMax: 1, ipMax: 2 });
      acquire(limiter, '10.0.0.1', 'alice@example.com');

      // Blocked by the e-mail limit: must not use up the address limit.
      for (let i = 0; i < 10; i += 1) limiter.tryAcquire('10.0.0.1', 'alice@example.com');
      expect(limiter.tryAcquire('10.0.0.1', 'bob@example.com').allowed).toBe(true);

      // And the block ends when the first attempt leaves the window, however often retried.
      vi.advanceTimersByTime(WINDOW_MS);
      expect(limiter.tryAcquire('10.0.0.1', 'alice@example.com').allowed).toBe(true);
    });
  });

  describe('valid login', () => {
    it('clears the attempts of the e-mail address', () => {
      const limiter = createLimiter();
      acquire(limiter, '10.0.0.1', 'alice@example.com');
      acquire(limiter, '10.0.0.1', 'alice@example.com');
      const valid = acquire(limiter, '10.0.0.1', 'alice@example.com');
      expect(limiter.tryAcquire('10.0.0.1', 'alice@example.com').allowed).toBe(false);

      valid.succeed();

      for (let i = 0; i < 3; i += 1) {
        expect(limiter.tryAcquire('10.0.0.1', 'alice@example.com').allowed).toBe(true);
      }
    });

    it('gives back only its own slot of the address limit, not the failures made from it', () => {
      const limiter = createLimiter({ ipMax: 3 });
      acquire(limiter, '10.0.0.1', 'victim1@example.com'); // failure
      acquire(limiter, '10.0.0.1', 'victim2@example.com'); // failure
      acquire(limiter, '10.0.0.1', 'mine@example.com').succeed();

      // Two failures still count against the address: one slot left, not three.
      expect(limiter.tryAcquire('10.0.0.1', 'victim3@example.com').allowed).toBe(true);
      expect(limiter.tryAcquire('10.0.0.1', 'victim4@example.com').allowed).toBe(false);
    });

    it('is harmless once its attempt has left the window', () => {
      const limiter = createLimiter({ ipMax: 1 });
      const attempt = acquire(limiter, '10.0.0.1', 'alice@example.com');
      vi.advanceTimersByTime(WINDOW_MS);
      acquire(limiter, '10.0.0.1', 'bob@example.com');

      attempt.succeed();

      // Bob's attempt, made after the window, still counts.
      expect(limiter.tryAcquire('10.0.0.1', 'carol@example.com').allowed).toBe(false);
    });
  });

  describe('memory', () => {
    it('forgets the keys whose attempts have all left the window', () => {
      const limiter = createLimiter();
      limiter.onModuleInit();
      acquire(limiter, '10.0.0.1', 'alice@example.com');
      acquire(limiter, '10.0.0.2', 'bob@example.com');
      expect(limiter.trackedKeys).toBe(4);

      vi.advanceTimersByTime(2 * WINDOW_MS);

      expect(limiter.trackedKeys).toBe(0);
      limiter.onModuleDestroy();
    });

    it('stops its timer on shutdown', () => {
      const limiter = createLimiter();
      limiter.onModuleInit();
      expect(vi.getTimerCount()).toBe(1);

      limiter.onModuleDestroy();

      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
