/**
 * The staff idle clock (30 minutes, a warning at 28). It follows `now()`, not a count of ticks,
 * so a tab that was throttled or a laptop that slept expires on the first tick after waking.
 *
 * `activity()` restarts the clock, except while the warning shows: from then on only the
 * "Stay signed in" button (which calls the server and starts a fresh timer) keeps the session,
 * so a stray mouse move cannot silently cancel a sign-out the user has been told about.
 */
export type IdleTimerInit = {
  warnMs: 1_680_000;
  idleMs: 1_800_000;
  now: () => number;
  onWarn(remainingMs: number): void;
  onExpire(): void;
};

const TICK_MS = 1000;

export function createIdleTimer(i: IdleTimerInit): { activity(): void; stop(): void } {
  let last = i.now();
  let warning = false;
  let done = false;
  const stop = () => {
    done = true;
    clearInterval(interval);
  };
  const interval = setInterval(() => {
    const idle = i.now() - last;
    if (idle >= i.idleMs) {
      stop();
      i.onExpire();
    } else if (!warning && idle >= i.warnMs) {
      warning = true;
      i.onWarn(i.idleMs - idle);
    }
  }, TICK_MS);
  return {
    activity() {
      if (!done && !warning) last = i.now();
    },
    stop,
  };
}
