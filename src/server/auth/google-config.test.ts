import { afterEach, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "../env.ts";
import { googleSignInOffered } from "./google-config.ts";

const ID = "123-abc.apps.googleusercontent.com";
const SECRET = "s".repeat(24);

function offered(vars: Record<string, string>): boolean {
  vi.stubEnv("APP_URL", "https://store.example");
  vi.stubEnv("GOOGLE_CLIENT_ID", "");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
  vi.stubEnv("GOOGLE_SIGN_IN_FAKE", "");
  vi.stubEnv("VERCEL_ENV", "");
  for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
  resetEnvForTests();
  return googleSignInOffered();
}

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
});

describe("googleSignInOffered", () => {
  it("is on with both Google values", () => {
    expect(offered({ GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: SECRET })).toBe(true);
  });

  it("is off with neither", () => {
    expect(offered({})).toBe(false);
  });

  it("is off, without throwing, when only one is set (the env refuses it)", () => {
    expect(offered({ GOOGLE_CLIENT_ID: ID })).toBe(false);
    expect(offered({ GOOGLE_CLIENT_SECRET: SECRET })).toBe(false);
  });

  it("is off without APP_URL, which the address Google returns to is built from", () => {
    expect(offered({ GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: SECRET, APP_URL: "" })).toBe(
      false,
    );
  });

  it("offers the fake in development, never where mocks are forbidden", () => {
    expect(offered({ GOOGLE_SIGN_IN_FAKE: "1" })).toBe(true);
    expect(offered({ GOOGLE_SIGN_IN_FAKE: "1", VERCEL_ENV: "production" })).toBe(false);
    expect(offered({ GOOGLE_SIGN_IN_FAKE: "1", MONGODB_DB: "aarvion_prod" })).toBe(false);
  });
});
