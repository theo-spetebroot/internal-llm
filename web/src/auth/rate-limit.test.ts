import { describe, expect, it } from 'vitest';

import { formatWait, parseRetryAfter } from './rate-limit';

describe('parseRetryAfter', () => {
  it('reads a number of seconds', () => {
    expect(parseRetryAfter('45')).toBe(45);
    expect(parseRetryAfter('1')).toBe(1);
    expect(parseRetryAfter(' 60 ')).toBe(60);
    expect(parseRetryAfter('3600')).toBe(3600);
  });

  it('gives nothing when the header is missing', () => {
    expect(parseRetryAfter(null)).toBeUndefined();
  });

  it.each([
    ['empty', ''],
    ['zero', '0'],
    ['negative', '-5'],
    ['fractional', '1.5'],
    ['text', 'soon'],
    ['an HTTP date', 'Wed, 21 Oct 2026 07:28:00 GMT'],
    ['too large to be exact', '99999999999999999999'],
  ])('gives nothing for a value that is %s', (_label, value) => {
    expect(parseRetryAfter(value)).toBeUndefined();
  });
});

describe('formatWait', () => {
  it.each([
    [0, '0 seconde'],
    [1, '1 seconde'],
    [2, '2 secondes'],
    [45, '45 secondes'],
    [59, '59 secondes'],
    [60, '1 min'],
    [65, '1 min 05 s'],
    [119, '1 min 59 s'],
    [120, '2 min'],
    [3600, '60 min'],
  ])('writes %d seconds as %j', (seconds, expected) => {
    expect(formatWait(seconds)).toBe(expected);
  });

  it('rounds a fraction of a second up and never goes below zero', () => {
    expect(formatWait(44.2)).toBe('45 secondes');
    expect(formatWait(-3)).toBe('0 seconde');
  });
});
