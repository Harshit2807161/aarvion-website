import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "@/server/env";
import { mockEmail } from "@/server/providers/mock-email";
import { mockSms } from "@/server/providers/mock-sms";
import { createMsg91Sms } from "@/server/providers/msg91-sms";
import { createResendEmail } from "@/server/providers/resend-email";
import { MockInProductionError, assertSendable, isTestSender } from "./sendable";

// Fake provider config for tests only.
const msg91 = createMsg91Sms({
  authKey: "test_auth_key_0123456789",
  senderId: "AARVON",
  templates: { otp: "otpTemplate0001" },
});
const resend = (from: string) =>
  createResendEmail({ apiKey: "re_test_0123456789abcdef", from, replyTo: null });
const verified = resend("Aarvion <orders@aarvion.test>");
const testSender = resend("Aarvion <onboarding@resend.dev>");

function stub(vars: Record<string, string>) {
  for (const k of ["VERCEL_ENV", "ALLOW_MOCKS_IN_PROD_BUILD", "MONGODB_DB", "MONGODB_URI"]) {
    vi.stubEnv(k, "");
  }
  vi.stubEnv("NODE_ENV", "test");
  for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
  resetEnvForTests();
}

beforeEach(() => stub({}));
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
});

describe("isTestSender", () => {
  it.each([
    ["Aarvion <onboarding@resend.dev>", true],
    ["Aarvion <a@x.resend.dev>", true],
    ["Aarvion <A@RESEND.DEV>", true],
    ["Aarvion <orders@aarvion.in>", false],
    ["Aarvion <orders@notresend.dev>", false],
    ["Aarvion <orders@resend.dev.aarvion.in>", false],
  ])("%j → %s", (from, want) => {
    expect(isTestSender(from)).toBe(want);
  });
});

describe("assertSendable in production", () => {
  beforeEach(() => stub({ VERCEL_ENV: "production" }));

  it("refuses a mock SMS provider with MockInProductionError, carrying no detail", () => {
    let err: unknown;
    try {
      assertSendable({ sms: mockSms, email: verified }, "sms");
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(MockInProductionError);
    expect((err as Error).name).toBe("MockInProductionError");
  });

  it("refuses a mock email provider", () => {
    expect(() => assertSendable({ sms: msg91, email: mockEmail }, "email")).toThrow(
      MockInProductionError,
    );
  });

  it("allows msg91 for SMS", () => {
    expect(() => assertSendable({ sms: msg91, email: mockEmail }, "sms")).not.toThrow();
  });

  it("allows Resend on a verified domain", () => {
    expect(() => assertSendable({ sms: mockSms, email: verified }, "email")).not.toThrow();
  });

  it("refuses Resend with the resend.dev test sender", () => {
    expect(() => assertSendable({ sms: msg91, email: testSender }, "email")).toThrow(
      MockInProductionError,
    );
  });
});

describe("assertSendable outside production", () => {
  it.each([
    ["a mock SMS", { sms: mockSms, email: mockEmail }, "sms"],
    ["a mock email", { sms: mockSms, email: mockEmail }, "email"],
    ["msg91", { sms: msg91, email: mockEmail }, "sms"],
    ["the Resend test sender", { sms: mockSms, email: testSender }, "email"],
  ] as const)("passes %s", (_l, deps, channel) => {
    expect(() => assertSendable(deps, channel)).not.toThrow();
  });
});
