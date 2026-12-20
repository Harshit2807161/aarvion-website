import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDeps, resetDepsForTests } from "../deps.ts";
import { resetEnvForTests } from "../env.ts";
import { assertCodesOffered, smsOffered } from "./sms-config.ts";

function setSms(value: string) {
  vi.stubEnv("SMS_PROVIDER", value);
  resetEnvForTests();
  resetDepsForTests();
}

beforeEach(() => setSms(""));
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
  resetDepsForTests();
});

describe("smsOffered", () => {
  it("is off only with SMS_PROVIDER=none", () => {
    expect(smsOffered()).toBe(true); // unset: the mock default
    for (const on of ["mock", "msg91"]) {
      setSms(on);
      expect(smsOffered(), on).toBe(true);
    }
    setSms("none");
    expect(smsOffered()).toBe(false);
  });

  it("never throws: an environment that cannot be read is today's behaviour", () => {
    setSms("nope");
    expect(smsOffered()).toBe(true);
  });
});

describe("assertCodesOffered", () => {
  it("refuses a phone with one fixed error while SMS is off, and never an email", () => {
    expect(() => assertCodesOffered("phone")).not.toThrow();
    setSms("none");
    expect(() => assertCodesOffered("phone")).toThrow(
      expect.objectContaining({ status: 403, code: "phone_codes_off" }),
    );
    expect(() => assertCodesOffered("email")).not.toThrow();
  });
});

describe("the none provider", () => {
  it("is built without any MSG91 key and refuses every send for good", async () => {
    setSms("none");
    const { sms } = getDeps();
    expect(sms.kind).toBe("none");
    await expect(sms.send({ to: "+919800000001", templateId: "otp", vars: {} })).rejects.toThrow(
      expect.objectContaining({ name: "ProviderError", code: "permanent", message: "sms_off" }),
    );
  });
});
