import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageRateLimiter, type MessageRateLimitResult } from './message-rate-limiter.js';

const WINDOW_MS = 60_000;

function createLimiter(max = 3): MessageRateLimiter {
  return new MessageRateLimiter({ max, windowMs: WINDOW_MS });
}

function blocked(result: MessageRateLimitResult) {
  if (result.allowed) throw new Error('Expected the message to be blocked');
  return result;
}

describe('MessageRateLimiter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('lets the configured number of messages through, then blocks', () => {
    const limiter = createLimiter();
    for (let i = 0; i < 3; i += 1) expect(limiter.tryAcquire('alice').allowed).toBe(true);

    expect(limiter.tryAcquire('alice').allowed).toBe(false);
  });

  it('does not let one user use up the quota of another', () => {
    const limiter = createLimiter();
    for (let i = 0; i < 3; i += 1) limiter.tryAcquire('alice');
    expect(limiter.tryAcquire('alice').allowed).toBe(false);

    expect(limiter.tryAcquire('bob').allowed).toBe(true);
  });

  it('tells how long to wait for the oldest message to leave the window, rounded up', () => {
    const limiter = createLimiter(2);
    limiter.tryAcquire('alice');
    vi.advanceTimersByTime(10_500);
    limiter.tryAcquire('alice');

    vi.advanceTimersByTime(1_000);

    // The first message is 11.5 s old: 48.5 s to go.
    expect(blocked(limiter.tryAcquire('alice')).retryAfterSeconds).toBe(49);
  });

  it('lets the user send again once the window has passed', () => {
    const limiter = createLimiter();
    for (let i = 0; i < 3; i += 1) limiter.tryAcquire('alice');
    expect(limiter.tryAcquire('alice').allowed).toBe(false);

    vi.advanceTimersByTime(WINDOW_MS);

    expect(limiter.tryAcquire('alice').allowed).toBe(true);
  });

  it('takes no slot for a rejected message, so insisting does not extend the wait', () => {
    const limiter = createLimiter(1);
    limiter.tryAcquire('alice');

    for (let i = 0; i < 5; i += 1) {
      vi.advanceTimersByTime(5_000);
      limiter.tryAcquire('alice');
    }

    // 25 s after the only accepted message.
    expect(blocked(limiter.tryAcquire('alice')).retryAfterSeconds).toBe(35);
  });

  it('forgets the users who stopped sending, once the window has passed', () => {
    const limiter = createLimiter();
    limiter.onModuleInit();
    limiter.tryAcquire('alice');
    expect(limiter.trackedKeys).toBe(1);

    vi.advanceTimersByTime(2 * WINDOW_MS);

    expect(limiter.trackedKeys).toBe(0);
    limiter.onModuleDestroy();
  });
});
