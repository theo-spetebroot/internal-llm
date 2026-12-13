import { useEffect, useState } from 'react';

import { formatWait } from './rate-limit';

interface RateLimitCountdownProps {
  /** Seconds to wait, counted from the moment this is first shown. */
  retryAfterSeconds: number;
  /** Called once the wait is over. Must be stable (e.g. `mutation.reset`), or the timer restarts. */
  onElapsed: () => void;
}

/**
 * The message shown after a `429`, with the remaining wait updated every second.
 *
 * The wait is counted against a deadline rather than by subtracting one per tick, so that a
 * background tab, whose timers are slowed down, shows the right figure as soon as it wakes up.
 * Screen readers get the wait once, in the text that does not change: announcing a new figure
 * every second would be noise, so the moving figure is hidden from them.
 */
export function RateLimitCountdown({ retryAfterSeconds, onElapsed }: RateLimitCountdownProps) {
  const [deadline] = useState(() => Date.now() + retryAfterSeconds * 1000);
  const [remaining, setRemaining] = useState(retryAfterSeconds);

  useEffect(() => {
    const timer = setInterval(() => {
      const left = Math.ceil((deadline - Date.now()) / 1000);
      if (left > 0) {
        setRemaining(left);
        return;
      }
      clearInterval(timer);
      onElapsed();
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [deadline, onElapsed]);

  return (
    <>
      <span className="sr-only">
        Trop de tentatives de connexion. Attendez {formatWait(retryAfterSeconds)} avant de
        réessayer.
      </span>
      <span aria-hidden="true">
        Trop de tentatives de connexion. Réessayez dans {formatWait(remaining)}.
      </span>
    </>
  );
}
