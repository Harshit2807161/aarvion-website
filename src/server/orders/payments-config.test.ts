import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const site = vi.hoisted(() => ({ onlinePayments: false }));
vi.mock("../../config/site.ts", async (orig) => {
  const real = await orig<typeof import("../../config/site.ts")>();
  return {
    ...real,
    SITE_CONFIG: {
      ...real.SITE_CONFIG,
      get onlinePayments() {
        return site.onlinePayments;
      },
    },
  };
});
import { resetEnvForTests } from "../env.ts";
import { onlinePaymentsEnabled, onlinePaymentsOffered } from "./payments-config.ts";

const KEYS = [
  "PAYMENTS_PROVIDER",
  "ONLINE_PAYMENTS_PREVIEW",
  "VERCEL_ENV",
  "NODE_ENV",
  "ALLOW_MOCKS_IN_PROD_BUILD",
  "MONGODB_DB",
  "MONGODB_URI",
] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

function setEnv(vars: Partial<Record<(typeof KEYS)[number], string>>) {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, { NODE_ENV: "test", ...vars });
  resetEnvForTests();
}

beforeEach(() => {
  site.onlinePayments = false;
  setEnv({});
});
afterAll(() => {
  for (const k of KEYS) {
    const env = process.env as Record<string, string | undefined>;
    if (saved[k] === undefined) delete env[k];
    else env[k] = saved[k];
  }
  resetEnvForTests();
});

describe("onlinePaymentsEnabled", () => {
  it("is off by default: the site flag is off and there is no preview flag", () => {
    expect(onlinePaymentsEnabled()).toBe(false);
  });

  it("follows SITE_CONFIG.onlinePayments, in production too", () => {
    site.onlinePayments = true;
    expect(onlinePaymentsEnabled()).toBe(true);
    setEnv({ VERCEL_ENV: "production", PAYMENTS_PROVIDER: "razorpay" });
    expect(onlinePaymentsEnabled()).toBe(true);
  });

  it("is never on with PAYMENTS_PROVIDER=none, whatever the flags say", () => {
    site.onlinePayments = true;
    setEnv({ PAYMENTS_PROVIDER: "none", ONLINE_PAYMENTS_PREVIEW: "1" });
    expect(onlinePaymentsEnabled()).toBe(false);
  });

  it("ONLINE_PAYMENTS_PREVIEW=1 turns it on only where mocks are allowed", () => {
    setEnv({ ONLINE_PAYMENTS_PREVIEW: "1" });
    expect(onlinePaymentsEnabled()).toBe(true);
    setEnv({ ONLINE_PAYMENTS_PREVIEW: "1", VERCEL_ENV: "production" });
    expect(onlinePaymentsEnabled()).toBe(false);
    setEnv({ ONLINE_PAYMENTS_PREVIEW: "1", MONGODB_DB: "aarvion_prod" });
    expect(onlinePaymentsEnabled()).toBe(false);
    setEnv({ ONLINE_PAYMENTS_PREVIEW: "1", VERCEL_ENV: "preview" });
    expect(onlinePaymentsEnabled()).toBe(true);
  });

  it("ONLINE_PAYMENTS_PREVIEW accepts only the literal 1", () => {
    setEnv({ ONLINE_PAYMENTS_PREVIEW: "true" });
    expect(() => onlinePaymentsEnabled()).toThrow(/ONLINE_PAYMENTS_PREVIEW/);
    setEnv({ ONLINE_PAYMENTS_PREVIEW: "" });
    expect(onlinePaymentsEnabled()).toBe(false);
  });
});

describe("onlinePaymentsOffered (the footer's and the cart's copy, V2 m11)", () => {
  it("says what checkout offers, the preview flag included", () => {
    expect(onlinePaymentsOffered()).toBe(false);
    setEnv({ ONLINE_PAYMENTS_PREVIEW: "1" });
    expect(onlinePaymentsOffered()).toBe(true);
    site.onlinePayments = true;
    setEnv({ PAYMENTS_PROVIDER: "none" });
    expect(onlinePaymentsOffered()).toBe(false);
  });

  it("never throws: an environment that cannot be read falls back to SITE_CONFIG", () => {
    setEnv({ ONLINE_PAYMENTS_PREVIEW: "true" });
    expect(onlinePaymentsOffered()).toBe(false);
    site.onlinePayments = true;
    expect(onlinePaymentsOffered()).toBe(true);
  });
});
