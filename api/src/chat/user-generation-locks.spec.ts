import { describe, expect, it } from 'vitest';

import { UserGenerationLocks } from './user-generation-locks.js';

describe('UserGenerationLocks', () => {
  it('lets a user take the lock once', () => {
    const locks = new UserGenerationLocks();

    expect(locks.tryAcquire('alice')).toBe(true);
    expect(locks.tryAcquire('alice')).toBe(false);
  });

  it('keeps the users apart', () => {
    const locks = new UserGenerationLocks();

    expect(locks.tryAcquire('alice')).toBe(true);
    expect(locks.tryAcquire('bob')).toBe(true);
  });

  it('gives the lock back on release', () => {
    const locks = new UserGenerationLocks();
    locks.tryAcquire('alice');

    locks.release('alice');

    expect(locks.tryAcquire('alice')).toBe(true);
  });

  it('does not mind releasing a lock nobody holds', () => {
    const locks = new UserGenerationLocks();

    locks.release('alice');

    expect(locks.tryAcquire('alice')).toBe(true);
  });

  it('only releases the user it is told to', () => {
    const locks = new UserGenerationLocks();
    locks.tryAcquire('alice');
    locks.tryAcquire('bob');

    locks.release('alice');

    expect(locks.tryAcquire('alice')).toBe(true);
    expect(locks.tryAcquire('bob')).toBe(false);
  });
});
