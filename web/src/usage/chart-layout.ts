import type { DailyPoint } from './stats-api';

/** One bar: a day, or the days from `date` to `endDate`. */
export interface ChartPoint extends DailyPoint {
  endDate: string;
}

/** Up to this number of days, the bars always have their day and their regular gap. */
const MAX_REGULAR_DAYS = 31;

/** Below this width, a bar is too thin to be read. */
export const MIN_BAR_PX = 3;
export const DENSE_GAP_PX = 1;

const DAYS_PER_WEEK = 7;

/**
 * How to show `dayCount` days in a chart of `width` pixels: a bar per day with the regular gaps,
 * a bar per day with thin gaps, or, when the bars would still be too thin, a bar per week. An
 * unknown width (0, before the first measure) never groups the days.
 */
export function chartLayout(dayCount: number, width: number): 'regular' | 'dense' | 'weekly' {
  if (dayCount <= MAX_REGULAR_DAYS) return 'regular';
  if (width === 0) return 'dense';
  const barWidth = (width - (dayCount - 1) * DENSE_GAP_PX) / dayCount;
  return barWidth >= MIN_BAR_PX ? 'dense' : 'weekly';
}

export function toPoints(days: readonly DailyPoint[]): ChartPoint[] {
  return days.map((day) => ({ ...day, endDate: day.date }));
}

/**
 * Adds the days up by groups of seven, counted back from the last one: the weeks end today, and
 * only the first one can be shorter.
 */
export function groupByWeek(days: readonly DailyPoint[]): ChartPoint[] {
  const weeks: ChartPoint[] = [];
  for (let end = days.length; end > 0; end -= DAYS_PER_WEEK) {
    const week = days.slice(Math.max(0, end - DAYS_PER_WEEK), end);
    const first = week[0];
    const last = week.at(-1);
    if (!first || !last) break;
    const sum = (value: (day: DailyPoint) => number) =>
      week.reduce((total, day) => total + value(day), 0);
    weeks.unshift({
      date: first.date,
      endDate: last.date,
      requests: sum((day) => day.requests),
      promptTokens: sum((day) => day.promptTokens),
      completionTokens: sum((day) => day.completionTokens),
    });
  }
  return weeks;
}
