import { describe, expect, it } from "vitest";
import { MarketingBody, ProfilePatch } from "./profile";

describe("ProfilePatch", () => {
  it("refuses a one-letter name, a hidden character and an extra key", () => {
    expect(ProfilePatch.safeParse({ name: "A" }).success).toBe(false);
    expect(ProfilePatch.safeParse({ name: "Asha‮Rao" }).success).toBe(false);
    expect(ProfilePatch.safeParse({ name: "Asha Rao", role: "admin" }).success).toBe(false);
    expect(ProfilePatch.safeParse({}).success).toBe(false);
  });

  it("trims the name", () => {
    expect(ProfilePatch.parse({ name: "  Asha Rao " })).toEqual({ name: "Asha Rao" });
  });
});

describe("MarketingBody", () => {
  it("takes a boolean only, and no other key", () => {
    expect(MarketingBody.safeParse({ optedIn: "true" }).success).toBe(false);
    expect(MarketingBody.safeParse({ optedIn: true, at: "now" }).success).toBe(false);
    expect(MarketingBody.parse({ optedIn: false })).toEqual({ optedIn: false });
  });
});
