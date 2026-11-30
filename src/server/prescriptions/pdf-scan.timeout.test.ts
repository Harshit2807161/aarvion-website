import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pdf } from "../../../tests/helpers/rx-fixtures";

/** A worker that does nothing until a test makes it speak, as a slow start or a hung parse would. */
const created = vi.hoisted(() => ({
  terminate: vi.fn(),
  workers: [] as import("node:events").EventEmitter[],
  throwOnCreate: false,
}));
vi.mock("node:worker_threads", () => ({
  Worker: class extends EventEmitter {
    terminate = created.terminate;
    constructor() {
      super();
      if (created.throwOnCreate) throw new Error("EAGAIN");
      created.workers.push(this);
    }
  },
}));

import {
  PDF_MAX_WAITING,
  PDF_SCAN_TIMEOUT_MS,
  PDF_WORKER_START_TIMEOUT_MS,
  scanPdf,
} from "./pdf-scan";

const ready = (i = created.workers.length - 1) =>
  created.workers[i]!.emit("message", { ready: true });

afterEach(() => {
  vi.useRealTimers();
  created.terminate.mockClear();
  created.workers = [];
  created.throwOnCreate = false;
});

describe("scanPdf: the parse clock starts when the worker is ready", () => {
  it("allows a parse one second after ready, then refuses the file and terminates its worker", async () => {
    expect(PDF_SCAN_TIMEOUT_MS).toBe(1000);
    vi.useFakeTimers();
    const result = scanPdf(pdf());
    await vi.advanceTimersByTimeAsync(0);
    ready();
    await vi.advanceTimersByTimeAsync(PDF_SCAN_TIMEOUT_MS + 1);
    expect(await result).toEqual({ ok: false, error: "corrupt" });
    expect(created.terminate).toHaveBeenCalledTimes(1);
  });

  it("does not count a slow start: ready after 3 s, then a quick answer, is ok", async () => {
    vi.useFakeTimers();
    let settled = false;
    const result = scanPdf(pdf()).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(3000);
    expect(settled).toBe(false);
    ready();
    await vi.advanceTimersByTimeAsync(PDF_SCAN_TIMEOUT_MS - 100);
    created.workers[0]!.emit("message", { ok: true, pages: 2 });
    expect(await result).toEqual({ ok: true, pages: 2 });
  });

  it("is busy, not corrupt, when the worker is not ready within the start-up cap", async () => {
    expect(PDF_WORKER_START_TIMEOUT_MS).toBeGreaterThan(PDF_SCAN_TIMEOUT_MS);
    vi.useFakeTimers();
    const result = scanPdf(pdf());
    await vi.advanceTimersByTimeAsync(PDF_WORKER_START_TIMEOUT_MS + 1);
    expect(await result).toEqual({ ok: false, error: "busy" });
    expect(created.terminate).toHaveBeenCalledTimes(1);
  });

  it("is busy when the worker fails or exits before ready, or cannot be created", async () => {
    vi.useFakeTimers();
    const failed = scanPdf(pdf());
    await vi.advanceTimersByTimeAsync(0);
    created.workers[0]!.emit("error", new Error("Cannot find package 'pdf-lib'"));
    expect(await failed).toEqual({ ok: false, error: "busy" });

    const exited = scanPdf(pdf());
    await vi.advanceTimersByTimeAsync(0);
    created.workers[1]!.emit("exit", 1);
    expect(await exited).toEqual({ ok: false, error: "busy" });

    created.throwOnCreate = true;
    expect(await scanPdf(pdf())).toEqual({ ok: false, error: "busy" });
  });

  it("is corrupt when the worker fails or exits after ready (the file broke the parse)", async () => {
    vi.useFakeTimers();
    const failed = scanPdf(pdf());
    await vi.advanceTimersByTimeAsync(0);
    ready(0);
    created.workers[0]!.emit("error", new Error("out of memory"));
    expect(await failed).toEqual({ ok: false, error: "corrupt" });

    const exited = scanPdf(pdf());
    await vi.advanceTimersByTimeAsync(0);
    ready(1);
    created.workers[1]!.emit("exit", 1);
    expect(await exited).toEqual({ ok: false, error: "corrupt" });
  });
});

describe("scanPdf: one scan per process", () => {
  it("runs one scan at a time, queues four, and refuses the next as busy", async () => {
    vi.useFakeTimers();
    const all = Array.from({ length: 1 + PDF_MAX_WAITING + 1 }, () => scanPdf(pdf()));
    await vi.advanceTimersByTimeAsync(0);
    expect(created.workers).toHaveLength(1); // only the first has a worker
    expect(await all[5]).toEqual({ ok: false, error: "busy" });
    for (let i = 0; i < 5; i++) {
      ready(i);
      await vi.advanceTimersByTimeAsync(PDF_SCAN_TIMEOUT_MS + 1);
    }
    expect(created.workers).toHaveLength(5); // each waiting scan ran, one after another
    expect(await Promise.all(all.slice(0, 5))).toEqual(
      Array.from({ length: 5 }, () => ({ ok: false, error: "corrupt" })),
    );
  });

  it("hands the slot on after a busy start-up, so the next scan still runs", async () => {
    vi.useFakeTimers();
    const first = scanPdf(pdf());
    const second = scanPdf(pdf());
    await vi.advanceTimersByTimeAsync(PDF_WORKER_START_TIMEOUT_MS + 1);
    expect(await first).toEqual({ ok: false, error: "busy" });
    expect(created.workers).toHaveLength(2);
    ready(1);
    created.workers[1]!.emit("message", { ok: true, pages: 1 });
    expect(await second).toEqual({ ok: true, pages: 1 });
  });
});
