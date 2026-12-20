import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("env", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("does not throw on import when MONGODB_URI is missing", async () => {
    vi.stubEnv("MONGODB_URI", "");
    const mod = await import("./env");
    mod.resetEnvForTests();
    expect(() => mod.getEnv()).not.toThrow();
  });

  it("getEnv() returns defaults", async () => {
    vi.stubEnv("MONGODB_DB", "");
    vi.stubEnv("VERCEL_ENV", "");
    const { getEnv, resetEnvForTests } = await import("./env");
    resetEnvForTests();
    expect(getEnv().MONGODB_DB).toBe("aarvion");
  });

  it("defaults FILE_STORE_LOCAL_DIR to .data/files and leaves BLOB_READ_WRITE_TOKEN unset", async () => {
    vi.stubEnv("FILE_STORE_LOCAL_DIR", "");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    const { getEnv, resetEnvForTests } = await import("./env");
    resetEnvForTests();
    expect(getEnv().FILE_STORE_LOCAL_DIR).toBe(".data/files");
    expect(getEnv().BLOB_READ_WRITE_TOKEN).toBeUndefined();
  });

  it("rejects an invalid VERCEL_ENV with the key named", async () => {
    vi.stubEnv("VERCEL_ENV", "staging");
    const { getEnv, resetEnvForTests, EnvError } = await import("./env");
    resetEnvForTests();
    expect(() => getEnv()).toThrow(/VERCEL_ENV/);
    expect(() => getEnv()).toThrow(EnvError);
  });

  it("caches the parsed result until reset", async () => {
    vi.stubEnv("MONGODB_DB", "first");
    const { getEnv, resetEnvForTests } = await import("./env");
    resetEnvForTests();
    expect(getEnv().MONGODB_DB).toBe("first");
    vi.stubEnv("MONGODB_DB", "second");
    expect(getEnv().MONGODB_DB).toBe("first");
    resetEnvForTests();
    expect(getEnv().MONGODB_DB).toBe("second");
  });
});

describe("envProblemKeys (H16 I1)", () => {
  it("names each key getEnv() would refuse, once, in schema order, and never a value", async () => {
    const { envProblemKeys } = await import("./env");
    const env = { EMAIL_REPLY_TO: "support", NODE_ENV: "staging", OTP_PEPPER: "short" };
    expect(envProblemKeys(env)).toEqual(["NODE_ENV", "EMAIL_REPLY_TO", "OTP_PEPPER"]);
  });

  it("is empty for an env getEnv() accepts, including an empty one", async () => {
    const { envProblemKeys } = await import("./env");
    expect(envProblemKeys({})).toEqual([]);
    expect(envProblemKeys({ EMAIL_REPLY_TO: "", UNKNOWN_KEY: "anything" })).toEqual([]);
  });
});

describe("requireEnv", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("throws an EnvError naming the key when unset", async () => {
    vi.stubEnv("OTP_PEPPER", "");
    const { requireEnv, resetEnvForTests, EnvError } = await import("./env");
    resetEnvForTests();
    expect(() => requireEnv("OTP_PEPPER")).toThrow(/OTP_PEPPER/);
    expect(() => requireEnv("OTP_PEPPER")).toThrow(EnvError);
  });

  it("returns the value when set", async () => {
    vi.stubEnv("OTP_PEPPER", "z".repeat(40));
    const { requireEnv, resetEnvForTests } = await import("./env");
    resetEnvForTests();
    expect(requireEnv("OTP_PEPPER")).toBe("z".repeat(40));
  });

  it("throws naming OTP_PEPPER when it is shorter than 32 characters", async () => {
    vi.stubEnv("OTP_PEPPER", "x".repeat(31));
    const { requireEnv, getEnv, resetEnvForTests } = await import("./env");
    resetEnvForTests();
    expect(() => requireEnv("OTP_PEPPER")).toThrow(/OTP_PEPPER/);
    expect(() => getEnv()).toThrow(/OTP_PEPPER/);
  });
});

describe("getSiteEnv", () => {
  afterEach(() => vi.unstubAllEnvs());
  const load = async () => (await import("./env")).getSiteEnv;

  it("does not throw on import, and returns APP_URL and VERCEL_ENV as given", async () => {
    vi.stubEnv("OTP_PEPPER", "short"); // an unrelated bad variable must not matter
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("APP_URL", " https://aarvion.example ");
    expect((await load())()).toEqual({ appUrl: "https://aarvion.example", vercelEnv: "preview" });
  });

  it("is lenient about APP_URL outside production", async () => {
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("APP_URL", "");
    expect((await load())()).toEqual({ appUrl: undefined, vercelEnv: undefined });
    vi.stubEnv("APP_URL", "not a url");
    expect((await load())().appUrl).toBe("not a url");
  });

  it("rejects an unknown VERCEL_ENV", async () => {
    vi.stubEnv("VERCEL_ENV", "bogus");
    const fn = await load();
    expect(() => fn()).toThrow(/VERCEL_ENV/);
  });

  it.each(["", "not a url"])("throws in production when APP_URL is %j", async (value) => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("APP_URL", value);
    const fn = await load();
    expect(() => fn()).toThrow(/APP_URL/);
  });

  it.each(["http://aarvion.example", "ftp://aarvion.example", "ws://aarvion.example"])(
    "throws in production when APP_URL is not https: %s",
    async (value) => {
      vi.stubEnv("VERCEL_ENV", "production");
      vi.stubEnv("APP_URL", value);
      const fn = await load();
      expect(() => fn()).toThrow(/APP_URL must be set to the site's public https URL/);
    },
  );

  it("still allows an http APP_URL outside production", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("APP_URL", "http://localhost:3000");
    expect((await load())().appUrl).toBe("http://localhost:3000");
  });

  it("accepts a valid APP_URL in production", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("APP_URL", "https://aarvion.in");
    expect((await load())().vercelEnv).toBe("production");
  });
});

describe("MSG91 config", () => {
  // Fake values for tests only.
  const KEY = "test_auth_key_0123456789";
  const TEMPLATES = JSON.stringify({ otp: "otpTemplate0001", shipped: "shippedTmpl01" });

  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    for (const k of ["MSG91_AUTH_KEY", "MSG91_SENDER_ID", "MSG91_TEMPLATES"]) vi.stubEnv(k, "");
  });
  afterEach(() => vi.unstubAllEnvs());

  async function load() {
    const mod = await import("./env");
    mod.resetEnvForTests();
    return mod;
  }

  it("leaves all three unset by default", async () => {
    const env = (await load()).getEnv();
    expect(env.MSG91_AUTH_KEY).toBeUndefined();
    expect(env.MSG91_SENDER_ID).toBeUndefined();
    expect(env.MSG91_TEMPLATES).toBeUndefined();
  });

  it("parses MSG91_TEMPLATES into a map and requireMsg91Config returns the config", async () => {
    vi.stubEnv("MSG91_AUTH_KEY", KEY);
    vi.stubEnv("MSG91_SENDER_ID", "AARVON");
    vi.stubEnv("MSG91_TEMPLATES", TEMPLATES);
    const { getEnv, requireMsg91Config } = await load();
    expect(requireMsg91Config(getEnv())).toEqual({
      authKey: KEY,
      senderId: "AARVON",
      templates: { otp: "otpTemplate0001", shipped: "shippedTmpl01" },
    });
  });

  it.each([
    ["not JSON", "{otp:"],
    ["a JSON array", '["otpTemplate0001"]'],
    ["an unknown key", JSON.stringify({ otp: "otpTemplate0001", promo_blast: "promoTmpl0001" })],
    ["no otp", JSON.stringify({ shipped: "shippedTmpl01" })],
    ["a bad id", JSON.stringify({ otp: "short" })],
  ])("rejects MSG91_TEMPLATES with %s, naming it and never echoing the value", async (_l, v) => {
    vi.stubEnv("MSG91_TEMPLATES", v);
    const { getEnv, EnvError } = await load();
    const err = (() => {
      try {
        getEnv();
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(EnvError);
    const msg = (err as Error).message;
    expect(msg).toMatch(/MSG91_TEMPLATES/);
    for (const part of ["otpTemplate0001", "promo_blast", "shippedTmpl01", "short", "{otp:"]) {
      expect(msg).not.toContain(part);
    }
  });

  it.each([
    ["MSG91_AUTH_KEY", "short"],
    ["MSG91_SENDER_ID", "AARVO1"],
    ["MSG91_SENDER_ID", "aarvon"],
  ])("rejects a malformed %s", async (k, v) => {
    vi.stubEnv(k, v);
    const { getEnv } = await load();
    expect(() => getEnv()).toThrow(new RegExp(k));
  });

  it.each(["MSG91_AUTH_KEY", "MSG91_SENDER_ID", "MSG91_TEMPLATES"])(
    "requireMsg91Config names %s when it is the first one missing",
    async (missing) => {
      const all = { MSG91_AUTH_KEY: KEY, MSG91_SENDER_ID: "AARVON", MSG91_TEMPLATES: TEMPLATES };
      for (const [k, v] of Object.entries(all)) vi.stubEnv(k, k === missing ? "" : v);
      const { getEnv, requireMsg91Config, EnvError } = await load();
      expect(() => requireMsg91Config(getEnv())).toThrow(EnvError);
      expect(() => requireMsg91Config(getEnv())).toThrow(new RegExp(missing));
    },
  );
});

describe("Resend config", () => {
  // Fake values for tests only.
  const KEY = "re_test_0123456789abcdef";
  const FROM = "Aarvion <orders@aarvion.test>";

  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    for (const k of ["RESEND_API_KEY", "EMAIL_FROM", "EMAIL_REPLY_TO"]) vi.stubEnv(k, "");
  });
  afterEach(() => vi.unstubAllEnvs());

  async function load() {
    const mod = await import("./env");
    mod.resetEnvForTests();
    return mod;
  }

  it("leaves all three unset by default", async () => {
    const env = (await load()).getEnv();
    expect([env.RESEND_API_KEY, env.EMAIL_FROM, env.EMAIL_REPLY_TO]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("returns the config, with a null reply-to when unset", async () => {
    vi.stubEnv("RESEND_API_KEY", KEY);
    vi.stubEnv("EMAIL_FROM", FROM);
    const { getEnv, requireResendConfig } = await load();
    expect(requireResendConfig(getEnv())).toEqual({ apiKey: KEY, from: FROM, replyTo: null });
  });

  it("passes EMAIL_REPLY_TO through", async () => {
    vi.stubEnv("RESEND_API_KEY", KEY);
    vi.stubEnv("EMAIL_FROM", FROM);
    vi.stubEnv("EMAIL_REPLY_TO", "help@aarvion.test");
    const { getEnv, requireResendConfig } = await load();
    expect(requireResendConfig(getEnv()).replyTo).toBe("help@aarvion.test");
  });

  it.each([
    ["RESEND_API_KEY", "sk_live_0123456789"],
    ["RESEND_API_KEY", "re_short"],
    ["EMAIL_FROM", "orders@aarvion.test"],
    ["EMAIL_FROM", "Aarvion <orders@aarvion.test"],
    ["EMAIL_FROM", `${"x".repeat(61)} <orders@aarvion.test>`],
    ["EMAIL_REPLY_TO", "not-an-email"],
  ])("rejects a malformed %s (%j)", async (k, v) => {
    vi.stubEnv(k, v);
    const { getEnv } = await load();
    expect(() => getEnv()).toThrow(new RegExp(k));
  });

  it.each(["RESEND_API_KEY", "EMAIL_FROM"])(
    "requireResendConfig names %s when it is the first one missing",
    async (missing) => {
      const all = { RESEND_API_KEY: KEY, EMAIL_FROM: FROM };
      for (const [k, v] of Object.entries(all)) vi.stubEnv(k, k === missing ? "" : v);
      const { getEnv, requireResendConfig, EnvError } = await load();
      expect(() => requireResendConfig(getEnv())).toThrow(EnvError);
      expect(() => requireResendConfig(getEnv())).toThrow(new RegExp(missing));
    },
  );
});

describe("Google sign-in config", () => {
  const ID = "123-abc.apps.googleusercontent.com";
  afterEach(() => vi.unstubAllEnvs());
  const load = async (vars: Record<string, string>) => {
    vi.resetModules();
    for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
    return import("./env.ts");
  };

  it("accepts both values, or neither", async () => {
    const both = await load({ GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: "s".repeat(24) });
    expect(both.getEnv().GOOGLE_CLIENT_ID).toBe(ID);
    const none = await load({ GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" });
    expect(none.getEnv().GOOGLE_CLIENT_ID).toBeUndefined();
  });

  it.each([
    [{ GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: "" }, "GOOGLE_CLIENT_SECRET"],
    [{ GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "s".repeat(24) }, "GOOGLE_CLIENT_ID"],
    [
      { GOOGLE_CLIENT_ID: "not-a-client-id", GOOGLE_CLIENT_SECRET: "s".repeat(24) },
      "GOOGLE_CLIENT_ID",
    ],
    [{ GOOGLE_SIGN_IN_FAKE: "yes" }, "GOOGLE_SIGN_IN_FAKE"],
  ])("refuses %j, naming %s and never the value", async (vars, key) => {
    const env = await load(vars);
    expect(() => env.getEnv()).toThrow(key);
    expect(env.envProblemKeys({ ...vars })).toEqual([key]);
    expect(() => env.getEnv()).not.toThrow("s".repeat(24));
  });
});
