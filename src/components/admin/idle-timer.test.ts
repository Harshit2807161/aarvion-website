import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIdleTimer } from "./idle-timer.ts";

const MIN = 60_000;

function setup() {
  const onWarn = vi.fn();
  const onExpire = vi.fn();
  const timer = createIdleTimer({
    warnMs: 1_680_000,
    idleMs: 1_800_000,
    now: () => Date.now(),
    onWarn,
    onExpire,
  });
  return { timer, onWarn, onExpire };
}

beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-12T09:00:00Z") }));
afterEach(() => vi.useRealTimers());

describe("createIdleTimer", () => {
  it("warns at 28 minutes with 120,000 ms left, and expires at 30", () => {
    const { onWarn, onExpire } = setup();
    vi.advanceTimersByTime(28 * MIN - 1000);
    expect(onWarn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(onWarn).toHaveBeenCalledTimes(1);
    expect(onWarn).toHaveBeenCalledWith(120_000);
    vi.advanceTimersByTime(2 * MIN - 1000);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(onExpire).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10 * MIN);
    expect(onWarn).toHaveBeenCalledTimes(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("activity at 27 minutes postpones the warning by a full 28", () => {
    const { timer, onWarn } = setup();
    vi.advanceTimersByTime(27 * MIN);
    timer.activity();
    vi.advanceTimersByTime(28 * MIN - 1000);
    expect(onWarn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(onWarn).toHaveBeenCalledWith(120_000);
  });

  it("activity during the warning does not reset it", () => {
    const { timer, onWarn, onExpire } = setup();
    vi.advanceTimersByTime(28 * MIN);
    expect(onWarn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(MIN);
    timer.activity();
    vi.advanceTimersByTime(MIN - 1000);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(onWarn).toHaveBeenCalledTimes(1);
  });

  it("follows the clock, not the tick count: a throttled tab expires on the first tick after sleep", () => {
    let t = 0;
    const onExpire = vi.fn();
    const onWarn = vi.fn();
    createIdleTimer({
      warnMs: 1_680_000,
      idleMs: 1_800_000,
      now: () => t,
      onWarn,
      onExpire,
    });
    t = 31 * MIN; // the laptop slept; timers did not run meanwhile
    vi.advanceTimersByTime(1000);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(onWarn).not.toHaveBeenCalled();
  });

  it("stop() ends it: nothing fires, activity is ignored", () => {
    const { timer, onWarn, onExpire } = setup();
    vi.advanceTimersByTime(10 * MIN);
    timer.stop();
    timer.activity();
    vi.advanceTimersByTime(60 * MIN);
    expect(onWarn).not.toHaveBeenCalled();
    expect(onExpire).not.toHaveBeenCalled();
  });
});
