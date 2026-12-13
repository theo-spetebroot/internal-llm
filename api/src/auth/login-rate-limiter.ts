import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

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
  /** Start times of the attempts still inside the window, oldest first. */
  private readonly byEmail = new Map<string, number[]>();
  private readonly byIp = new Map<string, number[]>();
  private sweepTimer: NodeJS.Timeout | undefined;

  constructor(@Inject(LOGIN_RATE_LIMIT_OPTIONS) private readonly options: LoginRateLimitOptions) {}

  onModuleInit(): void {
    // Keys of addresses that never come back would otherwise stay forever.
    this.sweepTimer = setInterval(() => {
      this.sweep(Date.now());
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
    const emailHits = this.liveHits(this.byEmail, email, now);
    const ipHits = this.liveHits(this.byIp, ip, now);

    const emailWait = this.waitMs(emailHits, this.options.emailMax, now);
    const ipWait = this.waitMs(ipHits, this.options.ipMax, now);
    if (emailWait > 0 || ipWait > 0) {
      return {
        allowed: false,
        scope: emailWait >= ipWait ? 'email' : 'ip',
        retryAfterSeconds: Math.ceil(Math.max(emailWait, ipWait) / 1000),
      };
    }

    emailHits.push(now);
    ipHits.push(now);
    this.byEmail.set(email, emailHits);
    this.byIp.set(ip, ipHits);

    return {
      allowed: true,
      attempt: {
        succeed: () => {
          this.byEmail.delete(email);
          this.release(this.byIp, ip, now);
        },
      },
    };
  }

  /** The attempts of `key` still inside the window (a new empty list for an unknown key). */
  private liveHits(map: Map<string, number[]>, key: string, now: number): number[] {
    const hits = map.get(key);
    if (!hits) return [];
    this.prune(hits, now);
    if (hits.length === 0) map.delete(key);
    return hits;
  }

  /** Time until a slot frees up, or 0 when the limit is not reached. */
  private waitMs(hits: number[], max: number, now: number): number {
    const oldest = hits[0];
    if (oldest === undefined || hits.length < max) return 0;
    return oldest + this.options.windowMs - now;
  }

  private prune(hits: number[], now: number): void {
    const windowStart = now - this.options.windowMs;
    let expired = 0;
    while (expired < hits.length && (hits[expired] ?? 0) <= windowStart) expired += 1;
    hits.splice(0, expired);
  }

  private release(map: Map<string, number[]>, key: string, startedAt: number): void {
    const hits = map.get(key);
    if (!hits) return;
    const index = hits.indexOf(startedAt);
    if (index !== -1) hits.splice(index, 1);
    if (hits.length === 0) map.delete(key);
  }

  private sweep(now: number): void {
    for (const map of [this.byEmail, this.byIp]) {
      for (const [key, hits] of map) {
        this.prune(hits, now);
        if (hits.length === 0) map.delete(key);
      }
    }
  }
}
