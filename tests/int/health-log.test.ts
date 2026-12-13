import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/health/route";
import { getDb } from "@/server/db/client";
import { resetEnvForTests } from "@/server/env";

// The parked F minors (H12 → H7): the health route logs a ping timeout and every failure by error
// name through `log`, never a driver message (it can carry the connection string).
vi.mock("@/server/db/client", () => ({ getDb: vi.fn() }));

const URI = "mongodb://health-user:hunter2@db.internal:27017";
const lines = () =>
  (["log", "warn", "error"] as const).flatMap((m) =>
    vi.mocked(console[m]).mock.calls.map((c) => JSON.parse(c[0] as string) as unknown),
  );

class MongoServerSelectionError extends Error {
  override name = "MongoServerSelectionError";
}

function pingWith(command: () => Promise<unknown>) {
  vi.mocked(getDb).mockResolvedValue({ command } as unknown as Awaited<ReturnType<typeof getDb>>);
}

beforeEach(() => {
  for (const m of ["log", "warn", "error"] as const) {
    vi.spyOn(console, m).mockImplementation(() => {});
  }
  vi.stubEnv("MONGODB_URI", URI);
  vi.stubEnv("VERCEL_ENV", "");
  resetEnvForTests();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetEnvForTests();
});

describe("GET /api/health logging", () => {
  it("logs a ping timeout, and the late failure by name only", async () => {
    vi.useFakeTimers();
    let fail!: (e: Error) => void;
    pingWith(() => new Promise((_resolve, reject) => (fail = reject)));
    const pending = GET();
    await vi.advanceTimersByTimeAsync(3500);
    const res = await pending;
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ status: "degraded", db: "down" });
    expect(lines()).toEqual([
      { level: "warn", event: "health: db ping timed out", timeoutMs: 3500 },
    ]);
    fail(new MongoServerSelectionError(`connect ECONNREFUSED ${URI}`));
    await vi.advanceTimersByTimeAsync(0);
    expect(lines()).toEqual([
      { level: "warn", event: "health: db ping timed out", timeoutMs: 3500 },
      {
        level: "error",
        event: "health: db ping failed",
        afterTimeout: true,
        err: "MongoServerSelectionError",
      },
    ]);
    expect(JSON.stringify(lines())).not.toMatch(/hunter2|db\.internal/);
  });

  it("logs a ping that fails in time by name only", async () => {
    pingWith(() => Promise.reject(new MongoServerSelectionError(`no server at ${URI}`)));
    const res = await GET();
    expect(res.status).toBe(503);
    expect(lines()).toEqual([
      { level: "error", event: "health: db ping failed", err: "MongoServerSelectionError" },
    ]);
  });

  it("logs nothing when the ping answers", async () => {
    pingWith(() => Promise.resolve({ ok: 1 }));
    expect((await GET()).status).toBe(200);
    expect(lines()).toEqual([]);
  });

  it("logs an invalid environment by key name, never the value", async () => {
    vi.stubEnv("VERCEL_ENV", "super-secret-value");
    resetEnvForTests();
    expect((await GET()).status).toBe(503);
    const [line] = lines() as [Record<string, unknown>];
    expect(line).toMatchObject({
      level: "error",
      event: "health: invalid environment",
      err: "EnvError",
    });
    expect(line.detail).toContain("VERCEL_ENV");
    expect(JSON.stringify(lines())).not.toContain("super-secret-value");
  });
});
