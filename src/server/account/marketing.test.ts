import { afterEach, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "../env.ts";
import { marketingChannelsOf, marketingConsent } from "./marketing.ts";

const T = new Date("2026-12-20T06:00:00Z");
function setSms(value: string) {
  vi.stubEnv("SMS_PROVIDER", value);
  resetEnvForTests();
}
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
});

describe("marketingConsent", () => {
  it("records the channels the opt-in offered: SMS and email while SMS is on", () => {
    setSms("mock");
    expect(marketingConsent(true, T)).toEqual({ optedIn: true, at: T, channels: ["sms", "email"] });
  });

  it("records email alone for an opt-in while SMS is off", () => {
    setSms("none");
    expect(marketingConsent(true, T)).toEqual({ optedIn: true, at: T, channels: ["email"] });
  });

  it("records no channel for an opt-out, in either state", () => {
    for (const v of ["mock", "none"]) {
      setSms(v);
      expect(marketingConsent(false, T)).toEqual({ optedIn: false, at: T });
    }
  });
});

describe("marketingChannelsOf", () => {
  it("is the stored channels, and never SMS for an email-only opt-in even once SMS is on", () => {
    setSms("mock");
    expect(marketingChannelsOf({ optedIn: true, at: T, channels: ["email"] })).toEqual(["email"]);
  });

  it("reads an opt-in stored before channels were recorded as SMS and email, its only wording", () => {
    expect(marketingChannelsOf({ optedIn: true, at: T })).toEqual(["sms", "email"]);
  });

  it("is empty for an opt-out, whatever is stored", () => {
    expect(marketingChannelsOf({ optedIn: false, at: T, channels: ["email"] })).toEqual([]);
  });
});
