import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as FAKE_PAGE } from "@/app/dev/google/route";
import { getDeps, resetDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { createFakeGoogle, fakeGoogleCode } from "@/server/providers/fake-google";
import { TEST_ORIGIN } from "../helpers/http";

/** The fake Google: what dev, e2e and Previews use instead of accounts.google.com. */
const T = new Date("2026-12-19T04:30:00Z");
const CALLBACK = `${TEST_ORIGIN}/api/auth/google/callback`;
const VERIFIER = "v".repeat(43);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

beforeEach(() => {
  vi.stubEnv("OTP_PEPPER", "x".repeat(64));
  vi.stubEnv("GOOGLE_SIGN_IN_FAKE", "1");
  vi.stubEnv("APP_URL", TEST_ORIGIN);
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("MONGODB_DB", "");
  resetEnvForTests();
  resetDepsForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
  resetDepsForTests();
});

/** The query the fake's authorization URL carries, as Google's would. */
function asked(): URLSearchParams {
  const url = new URL(
    getDeps().google!.authorizationUrl({
      state: "the-state",
      nonce: "the-nonce",
      codeChallenge: CHALLENGE,
      redirectUri: CALLBACK,
    }),
  );
  expect(url.origin + url.pathname).toBe(`${TEST_ORIGIN}/dev/google`);
  return url.searchParams;
}
const exchange = (code: string, over: object = {}) =>
  getDeps().google!.exchange({
    code,
    codeVerifier: VERIFIER,
    nonce: "the-nonce",
    redirectUri: CALLBACK,
    now: T,
    ...over,
  });
const person = { sub: "g-1", email: "asha@gmail.com", email_verified: true, name: "Asha" };

describe("the fake provider", () => {
  it("is what getDeps() gives with GOOGLE_SIGN_IN_FAKE=1, and is refused in production", () => {
    expect(getDeps().google?.kind).toBe("fake");
    vi.stubEnv("VERCEL_ENV", "production");
    resetEnvForTests();
    expect(() => createFakeGoogle()).toThrow("not available in production");
    expect(() => fakeGoogleCode(new URLSearchParams(), person)).toThrow();
  });

  it("is off with nothing set", () => {
    vi.stubEnv("GOOGLE_SIGN_IN_FAKE", "");
    resetEnvForTests();
    resetDepsForTests();
    expect(getDeps().google).toBeNull();
  });

  it("returns the person a code was made for, through the shared claim checks", async () => {
    expect(await exchange(fakeGoogleCode(asked(), person))).toEqual({
      sub: "g-1",
      email: "asha@gmail.com",
      emailVerified: true,
      hostedDomain: null,
      name: "Asha",
    });
  });

  it.each([
    ["another verifier (PKCE)", { codeVerifier: "w".repeat(43) }, "invalid_grant"],
    ["another redirect URI", { redirectUri: "https://evil.example/cb" }, "invalid_grant"],
    ["another nonce", { nonce: "other" }, "nonce"],
  ])("refuses %s, as Google would", async (_n, over, reason) => {
    const err = await exchange(fakeGoogleCode(asked(), person), over).catch((e: unknown) => e);
    expect(String((err as Error).message)).toContain(reason);
  });

  it("refuses a forged code and a token for another audience", async () => {
    const code = fakeGoogleCode(asked(), person);
    await expect(exchange(`A${code.slice(1)}`)).rejects.toThrow();
    await expect(exchange(fakeGoogleCode(asked(), { ...person, aud: "x" }))).rejects.toThrow("aud");
  });
});

describe("GET /dev/google", () => {
  const open = (q: URLSearchParams) => FAKE_PAGE(new Request(`${TEST_ORIGIN}/dev/google?${q}`));

  it("shows the chooser, then goes back to our own callback with a code or a cancel", async () => {
    const q = asked();
    const page = await open(q);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("cache-control")).toBe("no-store");

    q.set("choice", "continue");
    q.set("email", "asha@gmail.com");
    q.set("verified", "1");
    const back = new URL((await open(q)).headers.get("location")!);
    expect(back.origin + back.pathname).toBe(CALLBACK);
    expect(back.searchParams.get("state")).toBe("the-state");
    const id = await exchange(back.searchParams.get("code")!);
    expect(id).toMatchObject({ email: "asha@gmail.com", emailVerified: true });

    q.set("choice", "cancel");
    const cancelled = new URL((await open(q)).headers.get("location")!);
    expect(cancelled.searchParams.get("error")).toBe("access_denied");
    expect(cancelled.searchParams.has("code")).toBe(false);
  });

  it("escapes what it echoes", async () => {
    const q = asked();
    q.set("state", `"><script>alert(1)</script>`);
    const html = await (await open(q)).text();
    expect(html).not.toContain("<script>");
  });

  it("answers 404 for any other return address, and where mocks are forbidden", async () => {
    const q = asked();
    q.set("redirect_uri", "https://evil.example/api/auth/google/callback");
    expect((await open(q)).status).toBe(404);
    vi.stubEnv("VERCEL_ENV", "production");
    resetEnvForTests();
    await expect(open(asked())).rejects.toThrow();
  });
});
