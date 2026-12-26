import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { SlidingWindow } from '../common/rate-limit/sliding-window.js';

export const MESSAGE_RATE_LIMIT_OPTIONS = Symbol('MESSAGE_RATE_LIMIT_OPTIONS');

export interface MessageRateLimitOptions {
  /** Messages allowed per user within the window. */
  max: number;
  windowMs: number;
}

export type MessageRateLimitResult =
  { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Limits how many messages a user can send, since each one starts an LLM generation, the
 * expensive resource of the instance. Sliding window per user (not per address: the users of
 * one instance may share one), kept in memory.
 *
 * A rejected message takes no slot, so insisting never extends the wait. The state lives in
 * this process only: with several API instances each one would count on its own, and a restart
 * forgets everything. One instance is the deployment target (see README).
 */
@Injectable()
export class MessageRateLimiter implements OnModuleInit, OnModuleDestroy {
  private readonly byUser: SlidingWindow;
  private sweepTimer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(MESSAGE_RATE_LIMIT_OPTIONS) private readonly options: MessageRateLimitOptions,
  ) {
    this.byUser = new SlidingWindow(options.windowMs);
  }

  onModuleInit(): void {
    // Keys of users who stopped sending would otherwise stay forever.
    this.sweepTimer = setInterval(() => {
      this.byUser.sweep(Date.now());
    }, this.options.windowMs);
    this.sweepTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }

  /** Number of users currently tracked. */
  get trackedKeys(): number {
    return this.byUser.size;
  }

  /** Takes a slot for `userId`, or says how long to wait for one. */
  tryAcquire(userId: string): MessageRateLimitResult {
    const now = Date.now();
    const waitMs = this.byUser.waitMs(userId, this.options.max, now);
    if (waitMs > 0) return { allowed: false, retryAfterSeconds: Math.ceil(waitMs / 1000) };

    this.byUser.record(userId, now);
    return { allowed: true };
  }
}
