import { describe, expect, it } from "vitest";
import { IMAGE_MAX_WAITING, ImageBusyError, runImageJob } from "./queue";

/** A job that stays running until `release()`; `ran` flips when it starts. */
function held() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const state = { ran: false };
  const promise = runImageJob(async () => {
    state.ran = true;
    await gate;
    return "done";
  });
  return { promise, release, state };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("runImageJob", () => {
  it("never runs two jobs at once, and runs them in arrival order", async () => {
    const log: string[] = [];
    let running = 0;
    let peak = 0;
    const job = (name: string) =>
      runImageJob(async () => {
        running++;
        peak = Math.max(peak, running);
        log.push(`start ${name}@${Date.now()}`);
        await new Promise((r) => setTimeout(r, 15));
        log.push(`end ${name}@${Date.now()}`);
        running--;
        return name;
      });
    const out = await Promise.all([job("a"), job("b"), job("c")]);
    expect(out).toEqual(["a", "b", "c"]);
    expect(peak).toBe(1);
    expect(log.map((l) => l.split("@")[0])).toEqual([
      "start a",
      "end a",
      "start b",
      "end b",
      "start c",
      "end c",
    ]);
  });

  it("refuses the 6th concurrent job (one running, four waiting) with ImageBusyError", async () => {
    expect(IMAGE_MAX_WAITING).toBe(4);
    const first = held();
    const queued = [held(), held(), held(), held()];
    await tick();
    expect(first.state.ran).toBe(true);
    expect(queued.some((q) => q.state.ran)).toBe(false);

    const sixth = runImageJob(async () => "never");
    await expect(sixth).rejects.toBeInstanceOf(ImageBusyError);
    await expect(sixth).rejects.toMatchObject({ name: "ImageBusyError" });

    first.release();
    for (const q of queued) q.release();
    await Promise.all([first.promise, ...queued.map((q) => q.promise)]);
    // Space is free again once the queue drains.
    await expect(runImageJob(async () => "ok")).resolves.toBe("ok");
  });

  it("does not start a refused job", async () => {
    const jobs = [held(), held(), held(), held(), held()];
    let started = false;
    await expect(
      runImageJob(async () => {
        started = true;
      }),
    ).rejects.toBeInstanceOf(ImageBusyError);
    for (const j of jobs) j.release();
    await Promise.all(jobs.map((j) => j.promise));
    expect(started).toBe(false);
  });

  it("passes a failing job's error through and still runs the next job", async () => {
    const boom = new Error("boom");
    const failing = runImageJob(async () => {
      throw boom;
    });
    const next = runImageJob(async () => "after");
    await expect(failing).rejects.toBe(boom);
    await expect(next).resolves.toBe("after");
  });

  it("frees the slot when a job throws synchronously", async () => {
    await expect(
      runImageJob(() => {
        throw new Error("sync");
      }),
    ).rejects.toThrow("sync");
    await expect(runImageJob(async () => 1)).resolves.toBe(1);
  });
});
