import { describe, expect, it } from 'vitest';

import { SlidingWindow } from './sliding-window.js';

const WINDOW_MS = 60_000;

describe('SlidingWindow', () => {
  it('reports no wait while a key has fewer hits than the maximum', () => {
    const window = new SlidingWindow(WINDOW_MS);
    window.record('a', 0);
    window.record('a', 10);

    expect(window.waitMs('a', 3, 20)).toBe(0);
  });

  it('reports the time until the oldest hit leaves the window once the maximum is reached', () => {
    const window = new SlidingWindow(WINDOW_MS);
    window.record('a', 1_000);
    window.record('a', 5_000);

    expect(window.waitMs('a', 2, 10_000)).toBe(1_000 + WINDOW_MS - 10_000);
  });

  it('frees a slot exactly when the oldest hit is a full window old', () => {
    const window = new SlidingWindow(WINDOW_MS);
    window.record('a', 0);

    expect(window.waitMs('a', 1, WINDOW_MS - 1)).toBe(1);
    expect(window.waitMs('a', 1, WINDOW_MS)).toBe(0);
  });

  it('keeps the keys apart', () => {
    const window = new SlidingWindow(WINDOW_MS);
    window.record('a', 0);

    expect(window.waitMs('a', 1, 1)).toBeGreaterThan(0);
    expect(window.waitMs('b', 1, 1)).toBe(0);
  });

  it('forgets a released hit, and only that one', () => {
    const window = new SlidingWindow(WINDOW_MS);
    window.record('a', 100);
    window.record('a', 200);

    window.release('a', 100);

    expect(window.waitMs('a', 2, 300)).toBe(0);
    expect(window.waitMs('a', 1, 300)).toBe(200 + WINDOW_MS - 300);
  });

  it('ignores the release of an unknown hit or key', () => {
    const window = new SlidingWindow(WINDOW_MS);
    window.record('a', 100);

    window.release('a', 999);
    window.release('b', 100);

    expect(window.waitMs('a', 1, 200)).toBeGreaterThan(0);
  });

  it('clears every hit of a key', () => {
    const window = new SlidingWindow(WINDOW_MS);
    window.record('a', 0);
    window.record('a', 1);

    window.clear('a');

    expect(window.waitMs('a', 1, 2)).toBe(0);
    expect(window.size).toBe(0);
  });

  it('drops the expired keys when sweeping, and keeps the live ones', () => {
    const window = new SlidingWindow(WINDOW_MS);
    window.record('old', 0);
    window.record('recent', WINDOW_MS);
    expect(window.size).toBe(2);

    window.sweep(WINDOW_MS + 1);

    expect(window.size).toBe(1);
    expect(window.waitMs('recent', 1, WINDOW_MS + 1)).toBeGreaterThan(0);
  });
});
