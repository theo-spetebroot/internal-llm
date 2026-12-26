import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { SlidingWindow } from '../common/rate-limit/sliding-window.js';

export const LOGIN_RATE_LIMIT_OPTIONS = Symbol('LOGIN_RATE_LIMIT_OPTIONS');

export interface LoginRateLimitOptions {
  /** Attempts allowed per e-mail address within the window. */
  emailMax: number;
  /** Attempts allowed per client address within the window. */
  ipMax: number;
  windowMs: number;
}

/** A login attempt that was let through; tell the limiter when it turned out to be valid. */
export interface LoginAttempt {
  succeed: () => void;
}

export type LoginRateLimitResult =
  | { allowed: true; attempt: LoginAttempt }
  | {
      allowed: false;
      /** The limit that was hit (the one that lasts longest when both were). */
      scope: 'email' | 'ip';
      retryAfterSeconds: number;
    };

/**
 * Brute-force protection of the login route: sliding-window limits per e-mail address and per
 * client address, kept in memory.
 *
 * - An attempt takes its slot when it starts, before the password is checked, so concurrent
 *   requests cannot all get past a limit that none of them has used yet.
 * - A valid login gives its slot back and clears the e-mail's attempts, so a user who mistyped
 *   a few times starts afresh. The client address only gets its own slot back: a valid login
 *   proves nothing about the other attempts made from that address.
 * - A rejected request takes no slot, so it never extends the block.
 *
 * The state lives in this process only: with several API instances each one would count on its
 * own, and a restart forgets everything. One instance is the deployment target (see README).
 */
@Injectable()
export class LoginRateLimiter implements OnModuleInit, OnModuleDestroy {
  private readonly byEmail: SlidingWindow;
  private readonly byIp: SlidingWindow;
  private sweepTimer: NodeJS.Timeout | undefined;

  constructor(@Inject(LOGIN_RATE_LIMIT_OPTIONS) private readonly options: LoginRateLimitOptions) {
    this.byEmail = new SlidingWindow(options.windowMs);
    this.byIp = new SlidingWindow(options.windowMs);
  }

  onModuleInit(): void {
    // Keys of addresses that never come back would otherwise stay forever.
    this.sweepTimer = setInterval(() => {
      const now = Date.now();
      this.byEmail.sweep(now);
      this.byIp.sweep(now);
    }, this.options.windowMs);
    this.sweepTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }

  /** Number of keys currently tracked (e-mail addresses and client addresses). */
  get trackedKeys(): number {
    return this.byEmail.size + this.byIp.size;
  }

  /** `email` must already be normalized, the same way as for the credentials check. */
  tryAcquire(ip: string, email: string): LoginRateLimitResult {
    const now = Date.now();
    const emailWait = this.byEmail.waitMs(email, this.options.emailMax, now);
    const ipWait = this.byIp.waitMs(ip, this.options.ipMax, now);
    if (emailWait > 0 || ipWait > 0) {
      return {
        allowed: false,
        scope: emailWait >= ipWait ? 'email' : 'ip',
        retryAfterSeconds: Math.ceil(Math.max(emailWait, ipWait) / 1000),
      };
    }

    this.byEmail.record(email, now);
    this.byIp.record(ip, now);

    return {
      allowed: true,
      attempt: {
        succeed: () => {
          this.byEmail.clear(email);
          this.byIp.release(ip, now);
        },
      },
    };
  }
}
