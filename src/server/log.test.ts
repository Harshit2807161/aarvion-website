import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { EnvError } from "./env.ts";
import { SENSITIVE_KEY_WORDS, errorInfo, log, redactValue, scrub, type LogFields } from "./log.ts";

/**
 * Review Focus 3: a customer's name, phone, email, address, OTP, session token, Razorpay key or a
 * Mongo URI reaches `log` as a field value, inside an error or in the event text. Every row goes
 * through the real `log.*` call and is checked on the exact JSON line the console received.
 */
type Spy = MockInstance<(...args: unknown[]) => void>;
let out: { log: Spy; warn: Spy; error: Spy };

beforeEach(() => {
  out = {
    log: vi.spyOn(console, "log").mockImplementation(() => {}),
    warn: vi.spyOn(console, "warn").mockImplementation(() => {}),
    error: vi.spyOn(console, "error").mockImplementation(() => {}),
  };
});
afterEach(() => vi.restoreAllMocks());

/** The single line written through `stream`, parsed, plus its raw text. */
function only(stream: keyof typeof out): { raw: string; line: Record<string, unknown> } {
  const calls = out[stream].mock.calls;
  expect(calls).toHaveLength(1);
  expect(calls[0]).toHaveLength(1);
  const raw = calls[0]?.[0] as string;
  return { raw, line: JSON.parse(raw) as Record<string, unknown> };
}

const OBJECT_ID = "65a1b2c3d4e5f60718293a4b";
const HEX64 = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

describe("log.info field values (Review Focus 3)", () => {
  it.each<[string, LogFields, LogFields]>([
    ["an ObjectId", { orderId: OBJECT_ID }, { orderId: OBJECT_ID }],
    ["an order number", { number: "AAR-2611-00042" }, { number: "AAR-2611-00042" }],
    [
      "a Razorpay payment id",
      { paymentId: "pay_Nd3kL0aB9xYz12" },
      { paymentId: "pay_Nd3kL0aB9xYz12" },
    ],
    ["a code", { outcome: "refund_pending" }, { outcome: "refund_pending" }],
    // R7: an ObjectId with an isolated six-digit run (16% of real ids) is still kept.
    [
      "an ObjectId with a six-digit run",
      { userId: "65a1b2c3dae5f0a123456b7c" },
      { userId: "65a1b2c3dae5f0a123456b7c" },
    ],
    [
      "an ObjectId with a ten-digit run",
      { rxId: "65a1b2c39876543210abcdef" },
      { rxId: "65a1b2c39876543210abcdef" },
    ],
    [
      "an order number with six digits",
      { number: "AAR-2611-100042" },
      { number: "AAR-2611-100042" },
    ],
    [
      "a gateway id with a six-digit run",
      { refundId: "rfnd_Ab123456Cd" },
      { refundId: "rfnd_Ab123456Cd" },
    ],
    ["a webhook event id", { eventId: "evt_Nd3kL0aB9xYz12" }, { eventId: "evt_Nd3kL0aB9xYz12" }],
    ["a reference", { awb: "SR12345AB" }, { awb: "SR12345AB" }],
    ["a code with a colon", { outcome: "deferred:error" }, { outcome: "deferred:error" }],
    ["a full name", { name: "Asha Rao" }, { name: "[redacted]" }],
    ["a one-word name", { name: "Priyanka" }, { name: "[redacted]" }],
    [
      "a lowercase name under a name key",
      { patientName: "priyanka" },
      { patientName: "[redacted]" },
    ],
    ["a +91 phone", { phone: "+919876543210" }, { phone: "[redacted]" }],
    ["a bare phone", { mobile: "9876543210" }, { mobile: "[redacted]" }],
    ["a spaced +91 phone", { to: "+91 98765 43210" }, { to: "[redacted]" }],
    ["an email", { email: "asha.rao@example.com" }, { email: "[redacted]" }],
    ["an address line", { line1: "12, MG Road" }, { line1: "[redacted]" }],
    ["a pincode", { pin: "560001" }, { pin: "[redacted]" }],
    ["an OTP", { otp: "482913" }, { otp: "[redacted]" }],
    ["an OTP inside a code", { code: "otp_482913" }, { code: "[redacted]" }],
    ["a session token", { token: HEX64 }, { token: "[redacted]" }],
    ["a Razorpay signature", { signature: HEX64 }, { signature: "[redacted]" }],
    ["a Razorpay key", { key: "rzp_live_AbCdEf123" }, { key: "[redacted]" }],
    [
      "a key secret under a neutral-looking key",
      { keySecret: "AbCdEf1234567890GhIj" },
      { keySecret: "[redacted]" },
    ],
    [
      "a phone inside a gateway-shaped id",
      { paymentId: "pay_9876543210" },
      { paymentId: "[redacted]" },
    ],
    [
      "a phone inside an order-number shape",
      { number: "AAR-2611-9876543210" },
      { number: "[redacted]" },
    ],
    [
      "a base64url token",
      { session: "Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4cXV1eA" },
      { session: "[redacted]" },
    ],
    ["a Mongo URI", { uri: "mongodb+srv://u:p@h/db" }, { uri: "[redacted]" }],
    ["a bearer header", { auth: "Bearer abc.def" }, { auth: "[redacted]" }],
    ["prescription notes", { note: "Tab Dolo 650 twice daily" }, { note: "[redacted]" }],
    [
      "a URL with a query",
      { url: "https://aarvion.in/track?phone=9876543210" },
      { url: "[redacted]" },
    ],
    ["an empty string", { reason: "" }, { reason: "[redacted]" }],
    [
      "numbers, booleans and null",
      { count: 3, amountPaise: 38700, ok: true, rx: null },
      { count: 3, amountPaise: 38700, ok: true, rx: null },
    ],
    ["a phone passed as a number", { phone: 9876543210 }, { phone: "[redacted]" }],
    ["an OTP passed as a number", { otp: 482913 }, { otp: "[redacted]" }],
    ["a pincode passed as a number", { pincode: 560001 }, { pincode: "[redacted]" }],
    ["a medicine under a medicine key", { medicine: "atorvastatin" }, { medicine: "[redacted]" }],
    // Round 2 (N1): counters under a personal word stay readable; the personal number itself does not.
    [
      "ops counters under personal words",
      {
        otpAttempts: 3,
        contentLength: 512,
        bodyBytes: 2048,
        tokenTtlSeconds: 900,
        noteCount: 2,
        sendMs: 41,
      },
      {
        otpAttempts: 3,
        contentLength: 512,
        bodyBytes: 2048,
        tokenTtlSeconds: 900,
        noteCount: 2,
        sendMs: 41,
      },
    ],
    ["a phone-shaped counter", { otpAttempts: 9876543210 }, { otpAttempts: "[redacted]" }],
    // Amendment: a counter is kept only below 100,000, so an OTP or pincode cannot pass as one,
    // and `id` is no counter suffix (`accountId: 123456789012` is an account number).
    ["a five-digit counter", { contentLength: 48213 }, { contentLength: 48213 }],
    ["an OTP under a counter key", { otpAttempts: 482913 }, { otpAttempts: "[redacted]" }],
    ["a long number under a byte key", { bodyBytes: 9876543210 }, { bodyBytes: "[redacted]" }],
    ["an account number under an id key", { accountId: 123456789012 }, { accountId: "[redacted]" }],
    ["an Aadhaar under an id key", { aadhaarId: 234567890123 }, { aadhaarId: "[redacted]" }],
    ["a small number under a phone id key", { phoneId: 7 }, { phoneId: "[redacted]" }],
    // N3: identity, payment and network words, matched as whole words.
    ["an Aadhaar number", { aadhaar: 123456789012 }, { aadhaar: "[redacted]" }],
    ["a PAN", { pan: "ABCDE1234F" }, { pan: "[redacted]" }],
    ["a gender", { gender: "female" }, { gender: "[redacted]" }],
    ["a date of birth", { dob: "d1990x01" }, { dob: "[redacted]" }],
    ["a UPI id", { upiId: "asha_rao1" }, { upiId: "[redacted]" }],
    ["a VPA", { vpa: "asha_rao1" }, { vpa: "[redacted]" }],
    ["a card network", { cardNetwork: "visa" }, { cardNetwork: "[redacted]" }],
    ["an account reference", { accountRef: "ACC12345678" }, { accountRef: "[redacted]" }],
    ["an ip under ip", { clientIp: "proxy_internal" }, { clientIp: "[redacted]" }],
    ["an acronym key", { APIKey: "k_live_12345" }, { APIKey: "[redacted]" }],
    // Round 3: the common misspelling, digit boundaries and plural acronyms split into words.
    ["the aadhar spelling", { aadharRef: "x1234567" }, { aadharRef: "[redacted]" }],
    ["a word before a digit", { otp2: "abc_def" }, { otp2: "[redacted]" }],
    ["a digit inside a key", { address2Line: "mg_road" }, { address2Line: "[redacted]" }],
    ["a plural acronym", { userIPs: "proxy_internal" }, { userIPs: "[redacted]" }],
    ["a negative counter", { otpAttempts: -1 }, { otpAttempts: -1 }],
    // The digit split turns line1 into line, 1: the registry must hold "line", not "line1".
    ["an address line", { line1: "shahdara" }, { line1: "[redacted]" }],
    ["a pincode under line2", { line2: 560001 }, { line2: "[redacted]" }],
    ["an address line key", { addressLine2: "x" }, { addressLine2: "[redacted]" }],
    // H7: the round-3 carries. An acronym glued to a lowercase word is split both ways.
    ["an IPv6 under clientIPv6", { clientIPv6: "fe80_abcd" }, { clientIPv6: "[redacted]" }],
    ["an ipv4 key", { ipv4: "abc_def" }, { ipv4: "[redacted]" }],
    ["a lowercase-led ipv6 key", { clientIpv6: "abc_def" }, { clientIpv6: "[redacted]" }],
    ["a secret glued to an acronym", { APIsecret: "abc_def" }, { APIsecret: "[redacted]" }],
    [
      "a plural personal word",
      { otpsSent: 482913, keys: "abc_def" },
      { otpsSent: "[redacted]", keys: "[redacted]" },
    ],
    [
      "postal code keys",
      { zip: 560001, zipCode: "x560001", postCode: "abc_def", postalCode: "abc_def" },
      {
        zip: "[redacted]",
        zipCode: "[redacted]",
        postCode: "[redacted]",
        postalCode: "[redacted]",
      },
    ],
    [
      "a postcode as one word",
      { postcode: "abc_def", zipcode: "abc_def" },
      { postcode: "[redacted]", zipcode: "[redacted]" },
    ],
    [
      "ip is a whole word only",
      { shippingMethod: "standard", zipCount: 4 },
      { shippingMethod: "standard", zipCount: 4 },
    ],
  ])("%s", (_label, fields, expected) => {
    log.info("order placed", fields);
    expect(only("log").line).toEqual({ level: "info", event: "order placed", ...expected });
  });

  it("every registry word is one token of the key splitter, so it can match", () => {
    for (const word of SENSITIVE_KEY_WORDS) {
      out.log.mockClear();
      log.info("x", { [word]: "abc_def" });
      expect(only("log").line[word], word).toBe("[redacted]");
    }
  });

  it("drops a key that fails the key shape", () => {
    log.info("x", { "bad key!": "refund_pending", ok: true });
    expect(only("log").line).toEqual({ level: "info", event: "x", ok: true });
  });

  it("drops the reserved keys so a field cannot overwrite level, event or err", () => {
    log.warn("x", { level: "info", event: "other", err: "Fake", detail: "y", ok: false });
    expect(only("warn").line).toEqual({ level: "warn", event: "x", ok: false });
  });

  it("redacts a nested object or array that bypassed the types", () => {
    const fields = {
      user: { phone: "+919876543210" },
      list: ["asha@example.com"],
      n: 1n,
    } as unknown as LogFields;
    log.info("x", fields);
    const { raw, line } = only("log");
    expect(line).toEqual({
      level: "info",
      event: "x",
      user: "[redacted]",
      list: "[redacted]",
      n: "[redacted]",
    });
    expect(raw).not.toMatch(/9876543210|asha/);
  });

  it("writes exactly one JSON line per call to the matching stream", () => {
    log.info("a");
    log.warn("b");
    log.error("c");
    expect(only("log").line).toEqual({ level: "info", event: "a" });
    expect(only("warn").line).toEqual({ level: "warn", event: "b" });
    expect(only("error").line).toEqual({ level: "error", event: "c" });
  });
});

describe("log event text", () => {
  it("scrubs a phone pasted into the event", () => {
    log.info("user 9876543210 failed");
    expect(only("log").line.event).toBe("user [redacted] failed");
  });

  it("scrubs a phone split by spaces or dashes", () => {
    log.info("user 98765 43210 failed");
    log.info("user +91 98765-43210 failed");
    log.info("user 9 8 7 6 5 4 3 2 1 0 failed");
    expect(out.log.mock.calls.map((c) => JSON.parse(c[0] as string).event)).toEqual([
      "user [redacted] failed",
      "user [redacted] failed",
      "user [redacted] failed",
    ]);
  });

  it("scrubs an email and a token pasted into the event", () => {
    log.warn(`login asha.rao@example.com ${HEX64}`);
    expect(only("warn").line.event).toBe("login [redacted] [redacted]");
  });

  it("replaces an event that is not a plain lowercase literal", () => {
    log.info("Order for Asha Rao, 12 MG Road");
    const { raw, line } = only("log");
    expect(line.event).toBe("[redacted event]");
    expect(raw).not.toMatch(/Asha|MG Road/);
  });

  it("keeps the existing event strings H7 migrates", () => {
    for (const e of ["health: invalid environment", "webhook: unhandled", "sweep: rx/ prefix"])
      log.info(e);
    expect(out.log.mock.calls.map((c) => JSON.parse(c[0] as string).event)).toEqual([
      "health: invalid environment",
      "webhook: unhandled",
      "[redacted event]",
    ]);
  });
});

describe("log.error", () => {
  it("records only the error name, never the message", () => {
    const e = Object.assign(new Error("asha@example.com"), { name: "MongoServerError" });
    log.error("x", e);
    const { raw, line } = only("error");
    expect(line).toEqual({ level: "error", event: "x", err: "MongoServerError" });
    expect(raw).not.toContain("asha");
  });

  it("keeps a code-shaped code and a numeric Mongo code, never the stack", () => {
    const e = Object.assign(new Error("dup key: { phone: '+919876543210' }"), {
      name: "MongoServerError",
      code: 11000,
    });
    log.error("x", e, { orderId: OBJECT_ID });
    const { raw, line } = only("error");
    expect(line).toEqual({
      level: "error",
      event: "x",
      orderId: OBJECT_ID,
      err: "MongoServerError",
      code: "11000",
    });
    expect(raw).not.toMatch(/9876543210|at /);
  });

  it("keeps a string code that fits the code shape and drops one that does not", () => {
    log.error("x", Object.assign(new Error("m"), { code: "E482913" }));
    log.error("y", Object.assign(new Error("m"), { code: "gateway_unavailable" }));
    log.error("z", Object.assign(new Error("m"), { code: "ECONNRESET" }));
    const [a, b, c] = out.error.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(a).toEqual({ level: "error", event: "x", err: "Error" });
    expect(c).toEqual({ level: "error", event: "z", err: "Error", code: "ECONNRESET" });
    expect(b).toEqual({ level: "error", event: "y", err: "Error", code: "gateway_unavailable" });
  });

  it("keeps the scrubbed EnvError detail, which names keys only", () => {
    log.error(
      "health: invalid environment",
      new EnvError("Invalid environment variables:\nMONGODB_URI: …mongodb+srv://u:p@h/db"),
    );
    const { raw, line } = only("error");
    expect(line.err).toBe("EnvError");
    expect(line.detail).toContain("MONGODB_URI");
    expect(raw).not.toContain("u:p@");
  });

  it("does not treat an error merely named EnvError as one", () => {
    log.error("x", Object.assign(new Error("asha@example.com"), { name: "EnvError" }));
    expect(only("error").line).toEqual({ level: "error", event: "x", err: "EnvError" });
  });

  it("names a non-Error throw without its content", () => {
    log.error("x", "asha@example.com 9876543210");
    log.error("y", { phone: "+919876543210" });
    const lines = out.error.mock.calls.map((c) => c[0] as string);
    expect(lines.map((l) => JSON.parse(l).err)).toEqual(["NonError", "NonError"]);
    expect(lines.join("")).not.toMatch(/asha|9876543210/);
  });

  it("redacts an error name that is not a class name", () => {
    expect(errorInfo(Object.assign(new Error("m"), { name: "asha@example.com" }))).toEqual({
      err: "[redacted]",
    });
  });
});

describe("bounded cost (review I1)", () => {
  const MB = 1024 * 1024;
  // Wall time is noisy on a loaded machine: a preempted run can take 3x its real cost. The
  // regression this guards is quadratic, so it is slow on EVERY run (638 ms on ~1 KB of input,
  // seconds on more), while load only hits some. The fastest of several runs therefore still
  // exposes it, and a load spike cannot fake it. The warm-up run absorbs JIT and allocation cost.
  const RUNS = 7;
  const LIMIT_MS = 150;
  const fastest = (fn: () => void) => {
    fn();
    let best = Infinity;
    for (let i = 0; i < RUNS; i++) {
      const t = performance.now();
      fn();
      best = Math.min(best, performance.now() - t);
    }
    return best;
  };

  it.each([
    ["an event of dots", () => log.info("a.".repeat(MB / 2))],
    ["an event of digits", () => log.info("1".repeat(MB))],
    ["an order-number-shaped value", () => log.info("x", { number: "AAR-2611-" + "1".repeat(MB) })],
    ["a gateway-shaped value", () => log.info("x", { paymentId: "pay_" + "a".repeat(MB) })],
    ["a long code-like value", () => log.info("x", { outcome: "a.".repeat(MB / 2) })],
    ["an EnvError message", () => log.error("x", new EnvError("a.".repeat(MB / 2)))],
    [
      "an EnvError of short tokens",
      () => log.error("x", new EnvError("a.a.a.a. 9-9-9-9- ".repeat(MB / 18))),
    ],
    ["scrub itself", () => void scrub("a.".repeat(MB / 2))],
    // Round 3 (B1): shapes that made the truncation regex backtrack (638 ms before the fix).
    ["digits then short words", () => void scrub("1".repeat(1018) + " y z".repeat(MB / 4))],
    ["spaced digits then a word", () => void scrub("1 ".repeat(509) + "y z ".repeat(MB / 4))],
    ["dashed digits", () => void scrub("1-".repeat(MB / 2))],
    ["plus signs and digits", () => void scrub("+1 ".repeat(MB / 3) + "x")],
    ["one long token", () => void scrub("a".repeat(MB))],
    ["digits around a space", () => void scrub("9".repeat(600) + " " + "9".repeat(MB))],
  ])("%s of 1 MB stays linear (fastest of 7 runs under 150 ms)", (_label, fn) => {
    expect(fastest(fn)).toBeLessThan(LIMIT_MS);
  });

  it("refuses an over-long event and value", () => {
    log.info("a".repeat(600), { number: "AAR-2611-" + "1".repeat(100) });
    expect(only("log").line).toEqual({
      level: "info",
      event: "[redacted event]",
      number: "[redacted]",
    });
  });

  it("truncates a long EnvError detail with a marker, never leaving half an email", () => {
    const head = "Invalid environment variables:\nAPP_URL: bad ";
    // Short words (a long run would itself be scrubbed), sized so the email starts at 1020 and
    // the 1024-character cut lands inside it: the partial token is dropped, not kept.
    const words = "x ".repeat(Math.floor((1020 - head.length) / 2));
    const filler = " ".repeat(1020 - head.length - words.length) + words;
    log.error("x", new EnvError(head + filler + "asha.rao@example.com " + "y ".repeat(3000)));
    const { raw, line } = only("error");
    expect(line.detail).toBe(head + filler + "[truncated]");
    expect(raw).not.toContain("asha");
  });

  it("drops a grouped phone cut at the boundary, not just its last group", () => {
    const words = "x ".repeat(509);
    // 1018 characters, then a grouped phone whose second group is cut at 1024.
    expect(scrub(words + "98765 43210 tail")).toBe(words + "[truncated]");
    expect(scrub(words + "+91 98765 43210".slice(0, 6) + "1 2 3 4 5 6 7 8 9")).toBe(
      words + "[truncated]",
    );
  });

  it("scrub truncates with a marker", () => {
    expect(scrub("word ".repeat(1000))).toMatch(/^(word )+\[truncated\]$/);
  });
});

describe("the logger never throws", () => {
  it("logs a fixed line when serialisation fails", () => {
    vi.spyOn(JSON, "stringify").mockImplementationOnce(() => {
      throw new Error("boom");
    });
    expect(() => log.info("x", { ok: true })).not.toThrow();
    expect(out.error.mock.calls).toEqual([['{"level":"error","event":"log failure"}']]);
  });

  it("survives a hostile error object", () => {
    const hostile = new Proxy(new Error("m"), {
      get() {
        throw new Error("trap");
      },
    });
    expect(() => log.error("x", hostile)).not.toThrow();
  });

  it("survives a console that throws", () => {
    out.log.mockImplementation(() => {
      throw new Error("EPIPE");
    });
    expect(() => log.info("x")).not.toThrow();
  });
});

describe("redactValue and scrub", () => {
  it("keeps numbers, booleans and null", () => {
    expect([redactValue(0), redactValue(38700), redactValue(false), redactValue(null)]).toEqual([
      0,
      38700,
      false,
      null,
    ]);
  });

  it("scrubs every listed pattern", () => {
    expect(
      scrub(
        "+91-9876543210 a@b.co 482913 " +
          HEX64 +
          " rzp_test_Ab12 Bearer x.y mongodb://h/db https://x.in/?q=1",
      ),
    ).toBe(
      "[redacted] [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] [redacted]",
    );
  });
});
