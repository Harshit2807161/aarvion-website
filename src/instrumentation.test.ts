import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const imported = vi.hoisted(() => ({ count: 0 }));
vi.mock("./server/production-gate.ts", async (orig) => {
  imported.count += 1;
  return await orig<object>();
});

const saved = { ...process.env };

/** Today's real config (pending routes, legal gaps) plus a Preview-style env: refused in production. */
function setEnv(vars: Record<string, string>) {
  process.env = { PATH: saved.PATH, NODE_ENV: "test", ...vars } as NodeJS.ProcessEnv;
}

beforeEach(() => {
  vi.resetModules();
  imported.count = 0;
});
afterEach(() => {
  process.env = { ...saved };
});

describe("register()", () => {
  it("on the edge runtime resolves without importing the gate", async () => {
    setEnv({ NEXT_RUNTIME: "edge", VERCEL_ENV: "production", SMS_PROVIDER: "mock" });
    const { register } = await import("./instrumentation.ts");
    await expect(register()).resolves.toBeUndefined();
    expect(imported.count).toBe(0);
  });

  it("on Node with VERCEL_ENV=production and a bad env rejects with a ProductionGateError listing the keys", async () => {
    setEnv({ NEXT_RUNTIME: "nodejs", VERCEL_ENV: "production", SMS_PROVIDER: "mock" });
    const { register } = await import("./instrumentation.ts");
    const { ProductionGateError } = await import("./server/production-gate.ts");
    const err = await register().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProductionGateError);
    expect((err as InstanceType<typeof ProductionGateError>).keys).toEqual(
      expect.arrayContaining(["PENDING_ROUTES", "APP_URL", "SMS_PROVIDER", "SITE_CONFIG"]),
    );
    expect(imported.count).toBe(1);
  });

  it("on Node with VERCEL_ENV=preview resolves", async () => {
    setEnv({ NEXT_RUNTIME: "nodejs", VERCEL_ENV: "preview", SMS_PROVIDER: "mock" });
    const { register } = await import("./instrumentation.ts");
    await expect(register()).resolves.toBeUndefined();
  });

  it("on Node with no VERCEL_ENV (dev server, CI and the e2e build) resolves", async () => {
    for (const vars of <Record<string, string>[]>[
      { NODE_ENV: "development" },
      { NODE_ENV: "production", ALLOW_MOCKS_IN_PROD_BUILD: "1", APP_URL: "http://localhost:3100" },
    ]) {
      setEnv({ NEXT_RUNTIME: "nodejs", ...vars });
      const { register } = await import("./instrumentation.ts");
      await expect(register()).resolves.toBeUndefined();
    }
  });
});
