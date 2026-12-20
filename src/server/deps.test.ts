import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ put: vi.fn(), get: vi.fn(), del: vi.fn() }));
vi.mock("@vercel/blob", async (orig) => ({ ...(await orig<object>()), ...sdk }));
const site = vi.hoisted(() => ({ onlinePayments: false }));
vi.mock("../config/site.ts", async (orig) => {
  const real = await orig<typeof import("../config/site.ts")>();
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
import { EnvError, getEnv, resetEnvForTests } from "./env.ts";
import { createFileStore } from "./providers/file-store.ts";
import { readOutbox } from "./providers/outbox.ts";
import { createPaymentGateway, getDeps, resetDepsForTests, setDepsForTests } from "./deps.ts";
import { createFakePayments, signFakePayment } from "./providers/fake-payments.ts";
import { createMemoryFiles } from "./providers/memory-files.ts";

function setEnv(vars: Record<string, string>) {
  for (const k of [
    "APP_URL",
    "VERCEL_ENV",
    "NODE_ENV",
    "ALLOW_MOCKS_IN_PROD_BUILD",
    "SMS_PROVIDER",
    "EMAIL_PROVIDER",
    "PAYMENTS_PROVIDER",
    "FILE_STORE",
    "FILE_STORE_LOCAL_DIR",
    "BLOB_READ_WRITE_TOKEN",
    "MONGODB_DB",
    "RAZORPAY_KEY_ID",
    "RAZORPAY_KEY_SECRET",
    "RAZORPAY_WEBHOOK_SECRET",
    "MSG91_AUTH_KEY",
    "MSG91_SENDER_ID",
    "MSG91_TEMPLATES",
    "RESEND_API_KEY",
    "EMAIL_FROM",
    "EMAIL_REPLY_TO",
  ]) {
    delete process.env[k];
  }
  Object.assign(process.env, { NODE_ENV: "test", ...vars });
  resetEnvForTests();
  resetDepsForTests();
}

const saved = { ...process.env };
beforeEach(() => {
  site.onlinePayments = false;
  setEnv({});
});
afterEach(() => {
  process.env = { ...saved };
  resetEnvForTests();
  resetDepsForTests();
});

describe("getDeps guard", () => {
  it("builds mocks by default outside production", () => {
    expect(getDeps().payments).toBeDefined();
  });
  it("throws for mocks when VERCEL_ENV=production", () => {
    setEnv({ VERCEL_ENV: "production" });
    expect(() => getDeps()).toThrow(/mock providers are not allowed in production/i);
  });
  it("throws for mocks in a production NODE_ENV build without the override", () => {
    setEnv({ NODE_ENV: "production" });
    expect(() => getDeps()).toThrow(/mock providers are not allowed in production/i);
  });
  it("allows mocks in a production build with ALLOW_MOCKS_IN_PROD_BUILD=1", () => {
    setEnv({ NODE_ENV: "production", ALLOW_MOCKS_IN_PROD_BUILD: "1" });
    expect(() => getDeps()).not.toThrow();
  });
  it("still refuses mocks on VERCEL_ENV=production despite the override", () => {
    setEnv({ VERCEL_ENV: "production", NODE_ENV: "production", ALLOW_MOCKS_IN_PROD_BUILD: "1" });
    expect(() => getDeps()).toThrow(/mock providers are not allowed in production/i);
  });
  it("readOutbox throws in production", async () => {
    setEnv({ VERCEL_ENV: "production" });
    await expect(readOutbox("+919876543210")).rejects.toThrow(/not available in production/);
  });
  it("setDepsForTests overrides a provider", () => {
    setDepsForTests({ now: () => new Date(0) });
    expect(getDeps().now().getTime()).toBe(0);
  });
  it("labels the mock SMS and email providers with their kind", () => {
    expect(getDeps().sms.kind).toBe("mock");
    expect(getDeps().email.kind).toBe("mock");
  });
});

// Fake MSG91 values for tests only; no real key exists in the repo.
const MSG91 = {
  MSG91_AUTH_KEY: "test_auth_key_0123456789",
  MSG91_SENDER_ID: "AARVON",
  MSG91_TEMPLATES: JSON.stringify({ otp: "otpTemplate0001" }),
};

describe("SMS provider wiring", () => {
  it("builds the MSG91 adapter for SMS_PROVIDER=msg91 with full config", () => {
    setEnv({ SMS_PROVIDER: "msg91", ...MSG91 });
    expect(getDeps().sms.kind).toBe("msg91");
  });
  it("throws an EnvError naming MSG91_AUTH_KEY when it is missing", () => {
    setEnv({ SMS_PROVIDER: "msg91", ...MSG91, MSG91_AUTH_KEY: "" });
    expect(() => getDeps()).toThrow(EnvError);
    expect(() => getDeps()).toThrow(/MSG91_AUTH_KEY/);
  });
  it("reads no MSG91 variable when SMS_PROVIDER is mock", () => {
    setEnv({});
    expect(getDeps().sms.kind).toBe("mock");
  });
});

// Fake Resend values for tests only.
const RESEND = {
  RESEND_API_KEY: "re_test_0123456789abcdef",
  EMAIL_FROM: "Aarvion <orders@aarvion.test>",
};
const REAL_PROD = {
  VERCEL_ENV: "production",
  APP_URL: "https://aarvion.example",
  SMS_PROVIDER: "msg91",
  EMAIL_PROVIDER: "resend",
  PAYMENTS_PROVIDER: "none",
  ...MSG91,
  ...RESEND,
};

describe("email provider wiring", () => {
  it("builds the Resend adapter for EMAIL_PROVIDER=resend outside production", () => {
    setEnv({ EMAIL_PROVIDER: "resend", ...RESEND });
    expect(getDeps().email.kind).toBe("resend");
  });
  it("still allows the resend.dev test sender outside production", () => {
    setEnv({ EMAIL_PROVIDER: "resend", ...RESEND, EMAIL_FROM: "Aarvion <onboarding@resend.dev>" });
    expect(getDeps().email.testSender).toBe(true);
  });
  it.each(["RESEND_API_KEY", "EMAIL_FROM"])(
    "throws an EnvError naming %s when it is missing",
    (k) => {
      setEnv({ EMAIL_PROVIDER: "resend", ...RESEND, [k]: "" });
      expect(() => getDeps()).toThrow(EnvError);
      expect(() => getDeps()).toThrow(new RegExp(k));
    },
  );
  it("builds real SMS and email in production", () => {
    setEnv(REAL_PROD);
    const deps = getDeps();
    expect([deps.sms.kind, deps.email.kind]).toEqual(["msg91", "resend"]);
  });
  it("builds SMS_PROVIDER=none in production with no MSG91 key", () => {
    setEnv({ ...REAL_PROD, SMS_PROVIDER: "none", MSG91_AUTH_KEY: "", MSG91_TEMPLATES: "" });
    const deps = getDeps();
    expect([deps.sms.kind, deps.email.kind]).toEqual(["none", "resend"]);
  });
  it("refuses the resend.dev test sender in production", () => {
    setEnv({ ...REAL_PROD, EMAIL_FROM: "Aarvion <onboarding@resend.dev>" });
    expect(() => getDeps()).toThrow(
      "The Resend test sender is not allowed in production: verify a domain and set EMAIL_FROM",
    );
  });
  it("refuses an APP_URL that is not https where production rules apply (N9 ruling)", () => {
    const refused = /APP_URL/;
    for (const APP_URL of ["http://localhost:3000", "http://aarvion.example", "", "not a url"]) {
      setEnv({ ...REAL_PROD, APP_URL });
      expect(() => getDeps()).toThrow(refused);
    }
    // A local production build with mocks allowed (the e2e server) keeps its http localhost URL.
    setEnv({
      NODE_ENV: "production",
      ALLOW_MOCKS_IN_PROD_BUILD: "1",
      APP_URL: "http://localhost:3100",
    });
    expect(() => getDeps()).not.toThrow();
  });
  it("reports a mock SMS in production first, before the test sender", () => {
    setEnv({ ...REAL_PROD, SMS_PROVIDER: "mock", EMAIL_FROM: "Aarvion <onboarding@resend.dev>" });
    expect(() => getDeps()).toThrow(/mock providers are not allowed in production/i);
  });
});

const FAKE_KEYS = {
  RAZORPAY_KEY_ID: "rzp_test_FAKEFAKEFAKE00",
  RAZORPAY_KEY_SECRET: "fake_key_secret_for_tests_only",
  RAZORPAY_WEBHOOK_SECRET: "fake_webhook_secret_for_tests_only",
};

describe("payment gateway wiring", () => {
  it("builds the Razorpay adapter when all three keys are set", () => {
    setEnv({ PAYMENTS_PROVIDER: "razorpay", ...FAKE_KEYS });
    expect(getDeps().payments.kind).toBe("razorpay");
    expect(getDeps().payments.publicKeyId).toBe(FAKE_KEYS.RAZORPAY_KEY_ID);
  });
  it.each(Object.keys(FAKE_KEYS))("names %s when it is the missing Razorpay key", (missing) => {
    const keys: Record<string, string> = { ...FAKE_KEYS };
    delete keys[missing];
    setEnv({ PAYMENTS_PROVIDER: "razorpay", ...keys });
    expect(() => getDeps()).toThrow(new RegExp(missing));
    expect(() => getDeps()).toThrow(EnvError);
  });
  it("names the first missing key when several are missing", () => {
    setEnv({ PAYMENTS_PROVIDER: "razorpay", RAZORPAY_KEY_ID: FAKE_KEYS.RAZORPAY_KEY_ID });
    expect(() => getDeps()).toThrow(/RAZORPAY_KEY_SECRET/);
  });
  it("rejects a malformed key id", () => {
    setEnv({ PAYMENTS_PROVIDER: "razorpay", ...FAKE_KEYS, RAZORPAY_KEY_ID: "key_123" });
    expect(() => getDeps()).toThrow(/RAZORPAY_KEY_ID/);
  });
  it("builds none outside production, as a gateway that is not a mock", () => {
    setEnv({ PAYMENTS_PROVIDER: "none" });
    expect(getDeps().payments.kind).toBe("none");
  });
  it("builds none under VERCEL_ENV=production, and still refuses fake there", () => {
    setEnv({ VERCEL_ENV: "production", PAYMENTS_PROVIDER: "none" });
    expect(createPaymentGateway(getEnv()).kind).toBe("none");
    setEnv({ VERCEL_ENV: "production", PAYMENTS_PROVIDER: "fake" });
    expect(() => createPaymentGateway(getEnv())).toThrow(/not allowed in production/);
    expect(() => getDeps()).toThrow(/not allowed in production/);
  });
  it("refuses a rzp_test_ key only where mocks are forbidden and online payments are on", () => {
    const build = (vars: Record<string, string>) => {
      setEnv({ PAYMENTS_PROVIDER: "razorpay", ...FAKE_KEYS, ...vars });
      return createPaymentGateway(getEnv());
    };
    const live = { VERCEL_ENV: "production" };
    // COD-only production: allowed.
    site.onlinePayments = false;
    expect(build(live).kind).toBe("razorpay");
    // Online payments on, but not a production: allowed.
    site.onlinePayments = true;
    expect(build({}).kind).toBe("razorpay");
    // Both: refused, and a live key is accepted.
    expect(() => build(live)).toThrow(/test key/);
    expect(build({ ...live, RAZORPAY_KEY_ID: "rzp_live_FAKEFAKEFAKE00" }).kind).toBe("razorpay");
  });
  it("checks the env it is given, not the global one", () => {
    setEnv({ PAYMENTS_PROVIDER: "razorpay", ...FAKE_KEYS });
    const other = { ...getEnv(), RAZORPAY_KEY_SECRET: undefined };
    expect(() => createPaymentGateway(other)).toThrow(/RAZORPAY_KEY_SECRET/);
  });
  it("reads no Razorpay variable at import time", async () => {
    setEnv({ PAYMENTS_PROVIDER: "razorpay", RAZORPAY_KEY_ID: "not a key id" });
    vi.resetModules();
    await expect(import("./providers/razorpay.ts")).resolves.toHaveProperty("createRazorpay");
    await expect(import("./deps.ts")).resolves.toHaveProperty("getDeps");
  });
});

describe("file store wiring", () => {
  it("builds the memory store by default outside production", async () => {
    const files = getDeps().files;
    expect(files.kind).toBe("memory");
    await files.put("rx/u/a.webp", new Uint8Array([1]), "image/webp");
    expect((await files.get("rx/u/a.webp"))?.body).toEqual(new Uint8Array([1]));
  });
  it("keeps one store per process, so a put is visible to a later getDeps()", async () => {
    await getDeps().files.put("rx/u/b.webp", new Uint8Array([2]), "image/webp");
    expect(await getDeps().files.get("rx/u/b.webp")).not.toBeNull();
  });
  it("builds the local store for FILE_STORE=local", () => {
    setEnv({ FILE_STORE: "local", FILE_STORE_LOCAL_DIR: ".data/test-files" });
    expect(getDeps().files.kind).toBe("local");
  });
  it.each(["local", "memory"])(
    "on Vercel (VERCEL_ENV=preview), FILE_STORE=%s leaves the other providers working and fails only file access",
    async (store) => {
      setEnv({ FILE_STORE: store, VERCEL_ENV: "preview", ALLOW_MOCKS_IN_PROD_BUILD: "1" });
      expect(() => getDeps().now()).not.toThrow();
      expect(getDeps().sms).toBeDefined();
      const err = await getDeps()
        .files.put("rx/u/a.webp", new Uint8Array(1), "image/webp")
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(EnvError);
      expect((err as Error).message).toBe(
        `FILE_STORE=${store} does not persist across Vercel functions: use blob`,
      );
    },
  );
  it.each([
    ["local", { MONGODB_DB: "aarvion_prod" }],
    ["memory", { MONGODB_DB: "aarvion_prod" }],
    ["local", { NODE_ENV: "production" }],
  ])("refuses FILE_STORE=%s on first use where mocks are forbidden (%o)", async (store, extra) => {
    setEnv({ FILE_STORE: store, ...extra });
    const err = await createFileStore(getEnv())
      .get("rx/u/a.webp")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EnvError);
    expect((err as Error).message).toMatch(/not allowed in production/);
  });
  it("needs BLOB_READ_WRITE_TOKEN for FILE_STORE=blob on first file use, leaving the rest working", async () => {
    setEnv({ FILE_STORE: "blob" });
    const deps = getDeps();
    expect(deps.files.kind).toBe("blob");
    expect(() => deps.now()).not.toThrow();
    const err = await deps.files.delete("rx/u/a.webp").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EnvError);
    expect((err as Error).message).toMatch(/BLOB_READ_WRITE_TOKEN/);
  });
  it("loads the Blob store only on first use, with the token, on a preview", async () => {
    sdk.del.mockResolvedValue(undefined);
    setEnv({
      FILE_STORE: "blob",
      BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_test_not_a_secret",
      VERCEL_ENV: "preview",
      ALLOW_MOCKS_IN_PROD_BUILD: "1",
    });
    await getDeps().files.delete("rx/u/a.webp");
    expect(sdk.del).toHaveBeenCalledWith("rx/u/a.webp", {
      token: "vercel_blob_rw_test_not_a_secret",
    });
  });
});

// The mock audit (Phase H, H4): every dev provider is refused where production rules apply, both
// on a production deploy and on any env aimed at the production database. Providers fail when
// getDeps() builds; the file store fails on first use (review R3, I1: a mis-set FILE_STORE must
// not take OTP login down), which the production gate now also catches at build and boot.
describe("mock audit: every dev provider is refused where production rules apply", () => {
  const PROD_BLOB = {
    FILE_STORE: "blob",
    BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_test_not_a_secret",
  };
  const onVercel = { ...REAL_PROD, ...PROD_BLOB };
  const onProdDb = { ...REAL_PROD, ...PROD_BLOB, VERCEL_ENV: "", MONGODB_DB: "aarvion_prod" };
  const contexts = [
    ["VERCEL_ENV=production", onVercel],
    ["MONGODB_DB=aarvion_prod without VERCEL_ENV", onProdDb],
  ] as const;

  it.each(contexts)("builds real providers on %s (the baseline)", (_, base) => {
    setEnv(base);
    expect(() => getDeps()).not.toThrow();
  });
  it.each(
    contexts.flatMap(([ctx, base]) =>
      [
        ["SMS_PROVIDER", "mock"],
        ["EMAIL_PROVIDER", "mock"],
        ["PAYMENTS_PROVIDER", "fake"],
      ].map(
        ([key, value]) => [ctx, `${key}=${value}`, { ...base, [key as string]: value }] as const,
      ),
    ),
  )("on %s refuses %s when getDeps() builds", (_, __, env) => {
    setEnv(env);
    expect(() => getDeps()).toThrow(/not allowed in production/i);
  });
  it.each(
    contexts.flatMap(([ctx, base]) =>
      ["memory", "local"].map(
        (store) => [ctx, `FILE_STORE=${store}`, { ...base, FILE_STORE: store }] as const,
      ),
    ),
  )("on %s refuses %s on first file use", async (_, __, env) => {
    setEnv(env);
    const err = await getDeps()
      .files.put("rx/u/a.webp", new Uint8Array(1), "image/webp")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EnvError);
    expect((err as Error).message).toMatch(/not allowed in production/);
  });
});

describe("fake payment gateway", () => {
  it("verifies only its own HMAC", () => {
    const gw = createFakePayments();
    const good = signFakePayment("order_1", "pay_1");
    const verify = (paymentId: string, signature: string) =>
      gw.verifyPaymentSignature({ orderId: "order_1", paymentId, signature });
    expect(verify("pay_1", good)).toBe(true);
    expect(verify("pay_2", good)).toBe(false);
    expect(verify("pay_1", "short")).toBe(false);
    expect(verify("pay_1", "0".repeat(64))).toBe(false);
    expect(verify("pay_1", "z".repeat(64))).toBe(false);
  });
});

describe("memory file store", () => {
  it("round-trips and deletes", async () => {
    const f = createMemoryFiles();
    await f.put("rx/u/b.webp", new Uint8Array([1, 2]), "image/webp");
    expect(await f.get("rx/u/b.webp")).toEqual({
      body: new Uint8Array([1, 2]),
      contentType: "image/webp",
    });
    await f.delete("rx/u/b.webp");
    expect(await f.get("rx/u/b.webp")).toBeNull();
  });
});
