import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  assertProductionReady,
  ProductionGateError,
  productionGateProblems,
  type GateProblem,
} from "./production-gate.ts";

type Env = Record<string, string | undefined>;

const secret = () => randomBytes(32).toString("hex");

/** A correctly configured production env; every secret is generated per run. */
const GOOD: Env = {
  VERCEL_ENV: "production",
  NODE_ENV: "production",
  APP_URL: "https://aarvion.vercel.app",
  MONGODB_URI: `mongodb+srv://prod-user:${secret()}@cluster0.example.net/aarvion_prod?retryWrites=true`,
  MONGODB_DB: "aarvion_prod",
  CRON_SECRET: secret(),
  OTP_PEPPER: secret(),
  SMS_PROVIDER: "msg91",
  MSG91_AUTH_KEY: secret(),
  MSG91_SENDER_ID: "AARVON",
  MSG91_TEMPLATES: JSON.stringify({ otp: "otpTemplate0001" }),
  EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: `re_${secret()}`,
  EMAIL_FROM: "Aarvion <orders@aarvion.in>",
  ENQUIRY_INBOX: "bulk@aarvion.in",
  PAYMENTS_PROVIDER: "razorpay",
  RAZORPAY_KEY_ID: `rzp_live_${secret().slice(0, 14)}`,
  RAZORPAY_KEY_SECRET: secret(),
  RAZORPAY_WEBHOOK_SECRET: secret(),
  FILE_STORE: "blob",
  BLOB_READ_WRITE_TOKEN: `vercel_blob_rw_${secret()}`,
  BACKUP_KEY: randomBytes(32).toString("base64"),
  BACKUP_BLOB_READ_WRITE_TOKEN: `vercel_blob_rw_${secret()}`,
};

/** No pending routes, no legal gaps, online payments off: the config side of a ready store. */
const READY = { pendingRoutes: [], legalPending: [], onlinePayments: false } as const;

/**
 * Enum values are a fixed, public vocabulary (and "1" is part of key names such as MSG91_*), so
 * the leak check looks for every other value: URLs, URIs, database names, secrets and senders.
 */
const VOCABULARY = new Set(
  [
    "production",
    "preview",
    "development",
    "1",
    "mock",
    "msg91",
    "resend",
    "fake",
    "razorpay",
  ].concat(["none", "memory", "local", "blob", "aarvion_prod"]),
);

function expectNoValues(problems: GateProblem[], env: Env) {
  const text = problems.map((p) => p.message).join("\n");
  for (const value of Object.values(env)) {
    if (value === undefined || value === "" || VOCABULARY.has(value)) continue;
    expect(text, "a gate message echoed an env value").not.toContain(value);
  }
}

const keysOf = (env: Env, ctx: Parameters<typeof productionGateProblems>[1] = READY) =>
  productionGateProblems(env, ctx).map((p) => p.key);

describe("productionGateProblems", () => {
  it("passes a correctly configured production env", () => {
    expect(productionGateProblems(GOOD, READY)).toEqual([]);
  });

  it("passes PAYMENTS_PROVIDER=none without any Razorpay key (R10)", () => {
    const env: Env = { ...GOOD, PAYMENTS_PROVIDER: "none" };
    for (const k of ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET"]) {
      delete env[k];
    }
    expect(keysOf(env)).toEqual([]);
  });

  describe("SMS_PROVIDER=none (email sign-in only)", () => {
    const off: Env = { ...GOOD, SMS_PROVIDER: "none" };
    for (const k of ["MSG91_AUTH_KEY", "MSG91_SENDER_ID", "MSG91_TEMPLATES"]) delete off[k];

    it("passes without any MSG91 key", () => {
      expect(keysOf(off)).toEqual([]);
    });

    it.each<[string, Env]>([
      ["EMAIL_PROVIDER", { EMAIL_PROVIDER: undefined }],
      ["EMAIL_PROVIDER", { EMAIL_PROVIDER: "mock" }],
      ["RESEND_API_KEY", { RESEND_API_KEY: undefined }],
      ["EMAIL_FROM", { EMAIL_FROM: undefined }],
      ["EMAIL_FROM", { EMAIL_FROM: "Aarvion <onboarding@resend.dev>" }],
    ])("still needs working email: %s", (key, bad) => {
      expect(keysOf({ ...off, ...bad })).toEqual([key]);
    });

    it("turning SMS on again needs the three MSG91 keys", () => {
      expect(keysOf({ ...off, SMS_PROVIDER: "msg91" })).toEqual([
        "MSG91_AUTH_KEY",
        "MSG91_SENDER_ID",
        "MSG91_TEMPLATES",
      ]);
    });
  });

  it("checks nothing outside VERCEL_ENV=production, even with every key broken", () => {
    const broken: Env = { VERCEL_ENV: "preview", SMS_PROVIDER: "mock", DEBUG: "blob" };
    const ctx = { pendingRoutes: ["/account"], legalPending: ["gstin"], onlinePayments: true };
    expect(productionGateProblems(broken, ctx)).toEqual([]);
    expect(productionGateProblems({}, ctx)).toEqual([]);
    expect(productionGateProblems({ ...GOOD, VERCEL_ENV: undefined }, ctx)).toEqual([]);
  });

  // Each Business-values key, broken one at a time, yields exactly that key.
  const unset = undefined;
  it.each<[string, Env]>([
    ["APP_URL", { APP_URL: unset }],
    ["APP_URL", { APP_URL: "not a url" }],
    ["MONGODB_URI", { MONGODB_URI: unset }],
    ["MONGODB_DB", { MONGODB_DB: "aarvion_preview" }],
    ["MONGODB_DB", { MONGODB_DB: unset }],
    ["MONGODB_DB", { MONGODB_URI: "mongodb+srv://h/aarvion_preview" }],
    ["CRON_SECRET", { CRON_SECRET: unset }],
    ["CRON_SECRET", { CRON_SECRET: "short-cron-secret" }],
    ["OTP_PEPPER", { OTP_PEPPER: unset }],
    ["OTP_PEPPER", { OTP_PEPPER: "short-pepper" }],
    ["SMS_PROVIDER", { SMS_PROVIDER: unset }],
    ["SMS_PROVIDER", { SMS_PROVIDER: "mock" }],
    ["EMAIL_PROVIDER", { EMAIL_PROVIDER: unset }],
    ["EMAIL_PROVIDER", { EMAIL_PROVIDER: "mock" }],
    ["PAYMENTS_PROVIDER", { PAYMENTS_PROVIDER: unset }],
    ["PAYMENTS_PROVIDER", { PAYMENTS_PROVIDER: "fake" }],
    ["ALLOW_MOCKS_IN_PROD_BUILD", { ALLOW_MOCKS_IN_PROD_BUILD: "1" }],
    ["ONLINE_PAYMENTS_PREVIEW", { ONLINE_PAYMENTS_PREVIEW: "1" }],
    ["GOOGLE_SIGN_IN_FAKE", { GOOGLE_SIGN_IN_FAKE: "1" }],
    ["GOOGLE_CLIENT_SECRET", { GOOGLE_CLIENT_ID: "123-a.apps.googleusercontent.com" }],
    ["GOOGLE_CLIENT_ID", { GOOGLE_CLIENT_SECRET: "a-google-secret-value" }],
    [
      "GOOGLE_CLIENT_ID",
      { GOOGLE_CLIENT_ID: "nope", GOOGLE_CLIENT_SECRET: "a-google-secret-value" },
    ],
    ["RAZORPAY_KEY_ID", { RAZORPAY_KEY_ID: unset }],
    ["RAZORPAY_KEY_SECRET", { RAZORPAY_KEY_SECRET: unset }],
    ["RAZORPAY_WEBHOOK_SECRET", { RAZORPAY_WEBHOOK_SECRET: unset }],
    ["CRON_SECRET", { CRON_SECRET: " ".repeat(40) }],
    ["OTP_PEPPER", { OTP_PEPPER: ` ${"x".repeat(20)} `.padEnd(40, " ") }],
    ["APP_URL", { APP_URL: "https://[::ffff:127.0.0.1]" }],
    // Fix round 1 (M2 ruling): the provider credentials, validated like the env schema.
    ["MSG91_AUTH_KEY", { MSG91_AUTH_KEY: unset }],
    ["MSG91_AUTH_KEY", { MSG91_AUTH_KEY: "short-key" }],
    ["MSG91_SENDER_ID", { MSG91_SENDER_ID: unset }],
    ["MSG91_SENDER_ID", { MSG91_SENDER_ID: "aarvon" }],
    ["MSG91_TEMPLATES", { MSG91_TEMPLATES: JSON.stringify({ otp: "abc" }) }],
    ["MSG91_TEMPLATES", { MSG91_TEMPLATES: JSON.stringify({ otp: "otpTemplate0001", x: "y" }) }],
    ["RESEND_API_KEY", { RESEND_API_KEY: unset }],
    ["RESEND_API_KEY", { RESEND_API_KEY: "not-a-resend-key" }],
    ["EMAIL_FROM", { EMAIL_FROM: "orders@aarvion.in" }],
    ["MSG91_TEMPLATES", { MSG91_TEMPLATES: unset }],
    ["MSG91_TEMPLATES", { MSG91_TEMPLATES: "otp=otpTemplate0001" }],
    ["MSG91_TEMPLATES", { MSG91_TEMPLATES: JSON.stringify({ shipped: "shipTemplate0001" }) }],
    ["EMAIL_FROM", { EMAIL_FROM: unset }],
    ["EMAIL_FROM", { EMAIL_FROM: "Aarvion <onboarding@resend.dev>" }],
    ["ENQUIRY_INBOX", { ENQUIRY_INBOX: unset }],
    ["ENQUIRY_INBOX", { ENQUIRY_INBOX: "not an email" }],
    ["FILE_STORE", { FILE_STORE: "memory" }],
    ["FILE_STORE", { FILE_STORE: unset }],
    ["BLOB_READ_WRITE_TOKEN", { BLOB_READ_WRITE_TOKEN: unset }],
    ["BACKUP_KEY", { BACKUP_KEY: unset }],
    ["BACKUP_KEY", { BACKUP_KEY: randomBytes(16).toString("base64") }],
    ["BACKUP_KEY", { BACKUP_KEY: randomBytes(32).toString("hex") }],
    ["BACKUP_BLOB_READ_WRITE_TOKEN", { BACKUP_BLOB_READ_WRITE_TOKEN: unset }],
    ["DEBUG", { DEBUG: "blob" }],
    ["DEBUG", { DEBUG: "next:*,blob" }],
    ["NEXT_PUBLIC_DEBUG", { NEXT_PUBLIC_DEBUG: "blob" }],
    // H1 carry: next.config adds 'unsafe-eval' and ws: to the CSP off NODE_ENV alone.
    ["NODE_ENV", { NODE_ENV: "development" }],
  ])("refuses %s (%o), naming only that key and no value", (key, patch) => {
    const env = { ...GOOD, ...patch };
    const problems = productionGateProblems(env, READY);
    expect(problems.map((p) => p.key)).toEqual([key]);
    expectNoValues(problems, env);
  });

  // H16 I1: every key `getEnv()` would refuse at run time is refused here too, so a deploy can
  // never pass the gate and then answer 500 on every request.
  it.each<[string, Env]>([
    ["EMAIL_REPLY_TO", { EMAIL_REPLY_TO: "support" }],
    ["FAKE_PAYMENTS_SECRET", { FAKE_PAYMENTS_SECRET: "short-fake-secret" }],
    ["NODE_ENV", { NODE_ENV: "staging" }],
  ])("refuses %s when the env schema rejects it, naming only the key", (key, patch) => {
    const env = { ...GOOD, ...patch };
    const problems = productionGateProblems(env, READY);
    expect(problems.map((p) => p.key)).toEqual([key]);
    expect(problems[0]?.message).toBe(`${key} is refused by the env schema (src/server/env.ts).`);
    expectNoValues(problems, env);
  });

  it("names a key the env schema and a gate rule both refuse once", () => {
    const env = { ...GOOD, MSG91_SENDER_ID: "aarvon", RAZORPAY_KEY_ID: "rzp_bad" };
    expect(keysOf(env)).toEqual(["RAZORPAY_KEY_ID", "MSG91_SENDER_ID"]);
  });

  it("refuses a schema-invalid key even where no gate rule looks at it (PAYMENTS_PROVIDER=none)", () => {
    const env = { ...GOOD, PAYMENTS_PROVIDER: "none", RAZORPAY_KEY_ID: "rzp_bad" };
    expect(keysOf(env)).toEqual(["RAZORPAY_KEY_ID"]);
  });

  it.each([
    "http://x.in",
    "https://localhost:3000",
    "https://127.0.0.1",
    "https://app.localhost",
    "https://[::1]",
    "https://0.0.0.0",
    "ftp://aarvion.in",
  ])("refuses APP_URL %s", (APP_URL) => {
    expect(keysOf({ ...GOOD, APP_URL })).toEqual(["APP_URL"]);
  });

  it("passes the vercel.app APP_URL", () => {
    expect(keysOf({ ...GOOD, APP_URL: "https://aarvion.vercel.app" })).toEqual([]);
  });

  it("refuses MONGODB_DB=aarvion_prod when the URI path names another database", () => {
    const env = {
      ...GOOD,
      MONGODB_URI: "mongodb+srv://h/aarvion_preview",
      MONGODB_DB: "aarvion_prod",
    };
    expect(keysOf(env)).toEqual(["MONGODB_DB"]);
  });

  it("passes a URI with no database path", () => {
    expect(keysOf({ ...GOOD, MONGODB_URI: "mongodb+srv://h/?retryWrites=true" })).toEqual([]);
  });

  it("refuses PAYMENTS_PROVIDER=none while SITE_CONFIG.onlinePayments is on (H16 m1)", () => {
    // The footer and terms would promise UPI, cards and netbanking that checkout never offers.
    const cod: Env = { ...GOOD, PAYMENTS_PROVIDER: "none" };
    expect(keysOf(cod, { ...READY, onlinePayments: true })).toEqual(["PAYMENTS_PROVIDER"]);
    expect(keysOf(cod, { ...READY, onlinePayments: false })).toEqual([]);
  });

  it("allows a rzp_test_ key on a COD-only store and refuses it once online payments are on", () => {
    const env = { ...GOOD, RAZORPAY_KEY_ID: "rzp_test_FAKEFAKEFAKE00" };
    expect(keysOf(env, { ...READY, onlinePayments: false })).toEqual([]);
    expect(keysOf(env, { ...READY, onlinePayments: true })).toEqual(["RAZORPAY_KEY_ID"]);
    expect(keysOf(GOOD, { ...READY, onlinePayments: true })).toEqual([]);
  });

  it("names each pending route in one PENDING_ROUTES problem", () => {
    const problems = productionGateProblems(GOOD, { ...READY, pendingRoutes: ["/account"] });
    expect(problems.map((p) => p.key)).toEqual(["PENDING_ROUTES"]);
    expect(problems[0]?.message).toContain("/account");
  });

  it("names each pending legal field in one SITE_CONFIG problem", () => {
    const ctx = { ...READY, legalPending: ["gstin", "customerCare"] };
    const problems = productionGateProblems(GOOD, ctx);
    expect(problems.map((p) => p.key)).toEqual(["SITE_CONFIG"]);
    expect(problems[0]?.message).toMatch(/gstin.*customerCare/);
  });

  it("lists problems in the Business-values order", () => {
    const env: Env = { VERCEL_ENV: "production", DEBUG: "blob", NEXT_PUBLIC_DEBUG: "blob" };
    const ctx = { pendingRoutes: ["/checkout"], legalPending: ["gstin"], onlinePayments: false };
    expect(keysOf(env, ctx)).toEqual([
      "PENDING_ROUTES",
      "APP_URL",
      "MONGODB_URI",
      "MONGODB_DB",
      "CRON_SECRET",
      "OTP_PEPPER",
      "SMS_PROVIDER",
      "EMAIL_PROVIDER",
      "PAYMENTS_PROVIDER",
      "ENQUIRY_INBOX",
      "FILE_STORE",
      "BLOB_READ_WRITE_TOKEN",
      "BACKUP_KEY",
      "BACKUP_BLOB_READ_WRITE_TOKEN",
      "DEBUG",
      "NEXT_PUBLIC_DEBUG",
      "SITE_CONFIG",
    ]);
  });

  it("uses the real config by default: no route and no legal field is pending (P9, D1)", () => {
    const keys = productionGateProblems(GOOD).map((p) => p.key);
    expect(keys).not.toContain("PENDING_ROUTES");
    expect(keys).not.toContain("SITE_CONFIG");
  });

  // Review Focus 4: a Preview env copied wholesale into Production.
  it("refuses a Preview env copied into Production, listing every failing key and no value", () => {
    const preview: Env = {
      VERCEL_ENV: "production",
      NODE_ENV: "production",
      APP_URL: "http://localhost:3000",
      MONGODB_URI: `mongodb+srv://preview-user:${secret()}@cluster0.example.net/aarvion_preview`,
      MONGODB_DB: "aarvion_preview",
      OTP_PEPPER: secret(),
      SMS_PROVIDER: "mock",
      EMAIL_PROVIDER: "mock",
      PAYMENTS_PROVIDER: "fake",
      FAKE_PAYMENTS_SECRET: secret(),
      ALLOW_MOCKS_IN_PROD_BUILD: "1",
      ONLINE_PAYMENTS_PREVIEW: "1",
      RAZORPAY_KEY_ID: "rzp_test_PREVIEWKEY0001",
      FILE_STORE: "blob",
      BLOB_READ_WRITE_TOKEN: `vercel_blob_rw_${secret()}`,
    };
    const problems = productionGateProblems(preview, READY);
    const keys = problems.map((p) => p.key);
    for (const key of [
      "SMS_PROVIDER",
      "EMAIL_PROVIDER",
      "PAYMENTS_PROVIDER",
      "ALLOW_MOCKS_IN_PROD_BUILD",
      "MONGODB_DB",
      "APP_URL",
      "CRON_SECRET",
    ]) {
      expect(keys).toContain(key);
    }
    expect(new Set(keys).size).toBe(keys.length);
    expectNoValues(problems, preview);
  });
});

describe("assertProductionReady", () => {
  it("throws a ProductionGateError naming every failing key and no value", () => {
    const env: Env = { ...GOOD, SMS_PROVIDER: "mock", CRON_SECRET: "short-cron-secret" };
    let thrown: unknown;
    try {
      assertProductionReady(env);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ProductionGateError);
    const err = thrown as ProductionGateError;
    expect(err.name).toBe("ProductionGateError");
    expect(err.keys).toEqual(expect.arrayContaining(["CRON_SECRET", "SMS_PROVIDER"]));
    expect(err.message).toContain("CRON_SECRET");
    // M4: each key is printed once per line, never "KEY: KEY rule".
    for (const key of ["CRON_SECRET", "SMS_PROVIDER"]) {
      expect(err.message.split(key).length - 1).toBe(1);
    }
    for (const key of ["CRON_SECRET", "OTP_PEPPER", "MONGODB_URI", "APP_URL"]) {
      expect(err.message).not.toContain(env[key] as string);
    }
  });

  it("refuses to boot with EMAIL_REPLY_TO=support, naming the key and not the value (H16 I1)", () => {
    let thrown: unknown;
    try {
      assertProductionReady({ ...GOOD, EMAIL_REPLY_TO: "support" });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ProductionGateError);
    expect((thrown as ProductionGateError).keys).toContain("EMAIL_REPLY_TO");
    expect((thrown as Error).message).not.toMatch(/\bsupport\b/);
  });

  it("returns outside production", () => {
    expect(() => assertProductionReady({ VERCEL_ENV: "preview" })).not.toThrow();
    expect(() => assertProductionReady({})).not.toThrow();
  });
});

describe("Google sign-in in production", () => {
  it("passes with both values set, or neither", () => {
    const env: Env = {
      ...GOOD,
      GOOGLE_CLIENT_ID: "123-a.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET: secret(),
    };
    expect(keysOf(env)).toEqual([]);
    expectNoValues(productionGateProblems({ ...env, GOOGLE_CLIENT_ID: "x" }, READY), env);
  });
});
