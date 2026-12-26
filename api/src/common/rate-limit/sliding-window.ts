/**
 * Sliding-window hit counters, one list of timestamps per key, kept in memory. The building
 * block of the rate limiters (login attempts, messages sent): they decide what a key is and
 * how many hits it may have, this class only remembers the hits still inside the window.
 */
export class SlidingWindow {
  /** Start times of the hits still inside the window, oldest first. */
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly windowMs: number) {}

  /** Number of keys currently tracked. */
  get size(): number {
    return this.hits.size;
  }

  /** Time until a slot frees up for `key`, or 0 when it has fewer than `max` hits. */
  waitMs(key: string, max: number, now: number): number {
    const live = this.live(key, now);
    const oldest = live[0];
    if (oldest === undefined || live.length < max) return 0;
    return oldest + this.windowMs - now;
  }

  record(key: string, now: number): void {
    const live = this.live(key, now);
    live.push(now);
    this.hits.set(key, live);
  }

  /** Forgets the hit recorded at `startedAt`, if it is still inside the window. */
  release(key: string, startedAt: number): void {
    const live = this.hits.get(key);
    if (!live) return;
    const index = live.indexOf(startedAt);
    if (index !== -1) live.splice(index, 1);
    if (live.length === 0) this.hits.delete(key);
  }

  /** Forgets every hit of `key`. */
  clear(key: string): void {
    this.hits.delete(key);
  }

  /** Drops the expired hits of every key, and the keys left with none. */
  sweep(now: number): void {
    for (const [key, live] of this.hits) {
      this.prune(live, now);
      if (live.length === 0) this.hits.delete(key);
    }
  }

  /** The hits of `key` still inside the window (a new empty list for an unknown key). */
  private live(key: string, now: number): number[] {
    const live = this.hits.get(key);
    if (!live) return [];
    this.prune(live, now);
    if (live.length === 0) this.hits.delete(key);
    return live;
  }

  private prune(live: number[], now: number): void {
    const windowStart = now - this.windowMs;
    let expired = 0;
    while (expired < live.length && (live[expired] ?? 0) <= windowStart) expired += 1;
    live.splice(0, expired);
  }
}
