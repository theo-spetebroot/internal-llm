/**
 * The number of seconds to wait given by a `Retry-After` header, or `undefined` when the header
 * is missing or cannot be used. The API sends whole seconds, so that is all that is read: an
 * HTTP date, a negative or fractional number, zero or anything else counts as unusable and the
 * caller falls back to a message without a duration.
 */
export function parseRetryAfter(value: string | null): number | undefined {
  const trimmed = value?.trim();
  if (trimmed === undefined || !/^\d+$/.test(trimmed)) return undefined;

  const seconds = Number(trimmed);
  return Number.isSafeInteger(seconds) && seconds >= 1 ? seconds : undefined;
}

/**
 * A wait in French, short enough to be read at a glance while it counts down:
 * "1 seconde", "45 secondes", "2 min", "1 min 05 s". Zero is singular, as in French.
 */
export function formatWait(totalSeconds: number): string {
  const seconds = Math.max(0, Math.ceil(totalSeconds));
  if (seconds < 60) return `${String(seconds)} ${seconds > 1 ? 'secondes' : 'seconde'}`;

  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0
    ? `${String(minutes)} min`
    : `${String(minutes)} min ${String(rest).padStart(2, '0')} s`;
}
