import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "../env.ts";
import { newGoogleFlow, openGoogleFlow, sameState } from "./google-flow.ts";

const T = new Date("2026-12-19T04:30:00Z");
const at = (ms: number) => new Date(T.getTime() + ms);

beforeAll(() => {
  vi.stubEnv("OTP_PEPPER", "x".repeat(64));
  resetEnvForTests();
});
afterAll(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
});

describe("the Google flow cookie", () => {
  it("binds fresh random state, nonce and verifier, with the S256 challenge of the verifier", () => {
    const a = newGoogleFlow("/cart", T);
    const b = newGoogleFlow("/cart", T);
    for (const k of ["state", "nonce", "verifier"] as const) {
      expect(a.flow[k]).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(a.flow[k]).not.toBe(b.flow[k]);
    }
    expect(a.codeChallenge).toBe(createHash("sha256").update(a.flow.verifier).digest("base64url"));
    expect(openGoogleFlow(a.sealed, T)).toEqual(a.flow);
  });

  it("lasts 10 minutes, on the server's clock", () => {
    const { sealed } = newGoogleFlow(null, T);
    expect(openGoogleFlow(sealed, at(599_999))).not.toBeNull();
    expect(openGoogleFlow(sealed, at(600_000))).toBeNull();
  });

  it("is refused when missing, altered or signed under another key", () => {
    const { sealed } = newGoogleFlow("/cart", T);
    const [body, mac] = sealed.split(".") as [string, string];
    const longer = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), expiresAt: 9e15 }),
    ).toString("base64url");
    for (const bad of [null, "", "abc", `${longer}.${mac}`, `${body}.${mac.slice(1)}`, body]) {
      expect(openGoogleFlow(bad, T)).toBeNull();
    }
    vi.stubEnv("OTP_PEPPER", "y".repeat(64));
    resetEnvForTests();
    expect(openGoogleFlow(sealed, T)).toBeNull();
    vi.stubEnv("OTP_PEPPER", "x".repeat(64));
    resetEnvForTests();
  });

  it.each(["https://evil.example", "//evil.example", "/\\evil.example", "/api/auth/logout"])(
    "keeps only a page of ours as next, not %j",
    (next) => {
      expect(newGoogleFlow(next, T).flow.next).toBe("/");
    },
  );

  it("keeps a page of ours with its query", () => {
    const { sealed } = newGoogleFlow("/checkout?step=rx", T);
    expect(openGoogleFlow(sealed, T)?.next).toBe("/checkout?step=rx");
  });
});

describe("sameState", () => {
  it("matches only the same string, whatever the lengths", () => {
    expect(sameState("abc", "abc")).toBe(true);
    expect(sameState("abc", "abd")).toBe(false);
    expect(sameState("abc", "abcd")).toBe(false);
    expect(sameState("", "abc")).toBe(false);
  });
});
