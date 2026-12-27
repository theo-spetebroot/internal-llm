import { describe, expect, it } from 'vitest';

import { makeUserStats } from '@/test/stats-fixtures';

import { chartLayout, DENSE_GAP_PX, groupByWeek, MIN_BAR_PX } from './chart-layout';

describe('chartLayout', () => {
  it.each([7, 30])('keeps %i days as they are, at any width', (days) => {
    expect(chartLayout(days, 100)).toBe('regular');
    expect(chartLayout(days, 1_000)).toBe('regular');
  });

  it('shows 90 days while each bar has its minimum width, and weeks below', () => {
    const enough = 90 * MIN_BAR_PX + 89 * DENSE_GAP_PX;
    expect(chartLayout(90, enough)).toBe('dense');
    expect(chartLayout(90, enough - 1)).toBe('weekly');
  });

  it('does not group the days before the width is known', () => {
    expect(chartLayout(90, 0)).toBe('dense');
  });
});

describe('groupByWeek', () => {
  it('adds the days up in weeks that end on the last day, the first one being shorter', () => {
    const { daily } = makeUserStats({ days: 90, requestsPerDay: (index) => index });
    const weeks = groupByWeek(daily);

    expect(weeks).toHaveLength(13);
    expect(weeks.at(-1)).toMatchObject({
      date: daily[83]?.date,
      endDate: daily[89]?.date,
      requests: 83 + 84 + 85 + 86 + 87 + 88 + 89,
    });
    // 90 days are 12 weeks and 6 days.
    expect(weeks[0]).toMatchObject({
      date: daily[0]?.date,
      endDate: daily[5]?.date,
      requests: 0 + 1 + 2 + 3 + 4 + 5,
    });
    for (const key of ['requests', 'promptTokens', 'completionTokens'] as const) {
      const total = (points: readonly Record<typeof key, number>[]) =>
        points.reduce((sum, point) => sum + point[key], 0);
      expect(total(weeks)).toBe(total(daily));
    }
  });

  it('gives nothing for no day', () => {
    expect(groupByWeek([])).toEqual([]);
  });
});
