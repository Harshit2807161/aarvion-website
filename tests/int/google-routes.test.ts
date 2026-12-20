import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as FAKE_PAGE } from "@/app/dev/google/route";
import { GOOGLE_PENDING_COLLECTION } from "@/server/auth/google-pending";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { findOrCreateUserByIdentifier, USERS_COLLECTION } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { createFakeGoogle } from "@/server/providers/fake-google";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { googleBrowser } from "../helpers/google";
import { TEST_ORIGIN } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";

const T = new Date("2026-12-19T04:30:00Z");
const asha = { sub: "g-asha", email: "Asha@Gmail.com", email_verified: true, name: "Asha Rao" };
const FLOW = "__Host-aarv_google";
let clock: ReturnType<typeof installClock>;

const on = () => {
  vi.stubEnv("OTP_PEPPER", "x".repeat(64));
  vi.stubEnv("GOOGLE_SIGN_IN_FAKE", "1");
  vi.stubEnv("APP_URL", TEST_ORIGIN);
  vi.stubEnv("VERCEL_ENV", "");
  resetEnvForTests();
  resetDepsForTests();
  clock = installClock(T.toISOString());
};
beforeAll(async () => {
  on();
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
  vi.unstubAllEnvs();
  resetEnvForTests();
});
beforeEach(async () => {
  on();
  await clearCollections(
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    GOOGLE_PENDING_COLLECTION,
    RATE_LIMITS_COLLECTION,
    "audit_logs",
  );
});

const col = async (name: string) => (await getDb()).collection(name);
const where = (res: Response) => res.headers.get("location");
const EXPIRED = "/login?google=expired";

describe("start", () => {
  it("redirects to Google with a short, host-only, HttpOnly cookie and no-store", async () => {
    const { res, auth } = await googleBrowser().start("/cart");
    expect(res.status).toBe(303);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toMatch(
      /^__Host-aarv_google=[^;]+; Path=\/; Max-Age=600; Secure; HttpOnly; SameSite=Lax$/,
    );
    expect(auth?.searchParams.get("redirect_uri")).toBe(`${TEST_ORIGIN}/api/auth/google/callback`);
  });

  it("builds the return address from APP_URL, never the request's host", async () => {
    vi.stubEnv("APP_URL", "https://store.example");
    resetEnvForTests();
    const { auth } = await googleBrowser().start();
    expect(auth?.searchParams.get("redirect_uri")).toBe(
      "https://store.example/api/auth/google/callback",
    );
  });

  it("uses a new state, nonce and challenge each time", async () => {
    const [a, b] = [await googleBrowser().start(), await googleBrowser().start()];
    for (const k of ["state", "nonce", "code_challenge"]) {
      expect(a.auth?.searchParams.get(k)).toHaveLength(43);
      expect(a.auth?.searchParams.get(k)).not.toBe(b.auth?.searchParams.get(k));
    }
  });
});

describe("the switch off", () => {
  it.each([
    ["nothing set", { GOOGLE_SIGN_IN_FAKE: "" }],
    ["no APP_URL", { APP_URL: "" }],
    ["the fake asked for in production", { VERCEL_ENV: "production" }],
  ])("answers 404 everywhere with %s", async (_n, vars) => {
    const b = googleBrowser();
    await b.start();
    const off = () => {
      for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
      resetEnvForTests();
    };
    const all = [await b.back(asha, off), (await b.start()).res];
    for (const res of all) expect(res.status).toBe(404);
  });
});

describe("state, nonce and code", () => {
  it.each([
    ["missing", (q: URLSearchParams) => q.delete("state")],
    ["wrong", (q: URLSearchParams) => q.set("state", "x".repeat(43))],
  ])("a %s state signs nobody in, and clears the cookie", async (_n, change) => {
    const b = googleBrowser();
    await b.start("/cart");
    expect(where(await b.back(asha, change))).toBe(EXPIRED);
    expect(b.jar.size).toBe(0);
    expect(await (await col(RATE_LIMITS_COLLECTION)).countDocuments()).toBe(0);
  });

  it("no cookie, or an altered one, is refused", async () => {
    const b = googleBrowser();
    await b.start();
    const sealed = b.jar.get(FLOW)!;
    b.jar.delete(FLOW);
    expect(where(await b.back(asha))).toBe(EXPIRED);
    b.jar.set(FLOW, `A${sealed.slice(1)}`);
    expect(where(await b.back(asha))).toBe(EXPIRED);
  });

  it("a state works once, even if the cookie is put back", async () => {
    const b = googleBrowser();
    await b.start();
    const sealed = b.jar.get(FLOW)!;
    expect(where(await b.back(asha))).toBe("/login?google=continue");
    b.jar.set(FLOW, sealed);
    expect(where(await b.back(asha))).toBe(EXPIRED);
  });

  it("an attempt expires after 10 minutes", async () => {
    const b = googleBrowser();
    await b.start();
    clock.advance(600_000);
    expect(where(await b.back(asha))).toBe(EXPIRED);
  });

  it.each([
    ["nonce", { ...asha, nonce: "other" }],
    ["audience", { ...asha, aud: "other" }],
  ])("a token with another %s is refused", async (_n, person) => {
    const b = googleBrowser();
    expect(where(await b.signIn(person))).toBe("/login?google=failed");
    expect(b.jar.size).toBe(0);
  });

  it("a code made for another attempt is refused (PKCE)", async () => {
    const [mine, theirs] = [googleBrowser(), googleBrowser()];
    const { auth } = await theirs.start();
    await mine.start();
    const { fakeGoogleCode } = await import("@/server/providers/fake-google");
    const stolen = fakeGoogleCode(auth!.searchParams, asha);
    expect(where(await mine.back(asha, (q) => q.set("code", stolen)))).toBe("/login?google=failed");
  });
});

describe("how Google can end", () => {
  it.each([
    ["cancelled", { error: "access_denied" }],
    ["failed", { error: "server_error" }],
    ["failed", { iss: "https://evil.example" }],
    ["failed", { code: "" }],
  ])("says %s and keeps next for %j", async (reason, query) => {
    const b = googleBrowser();
    await b.start("/checkout");
    const res = await b.back(asha, (q) => {
      for (const [k, v] of Object.entries(query)) q.set(k, v);
    });
    expect(where(res)).toBe(`/login?google=${reason}&next=%2Fcheckout`);
    expect(b.jar.size).toBe(0);
  });

  it("says failed when the exchange throws, and when Google gives no email", async () => {
    setDepsForTests({
      google: { ...createFakeGoogle(), exchange: () => Promise.reject(new Error("timeout")) },
    });
    const b = googleBrowser();
    expect(where(await b.signIn(asha))).toBe("/login?google=failed");
    expect(b.jar.size).toBe(0);
    on();
    expect(where(await b.signIn({ sub: "g-x" }))).toBe("/login?google=failed");
  });

  it("clears the attempt and says failed even when the server cannot read it", async () => {
    const b = googleBrowser();
    await b.start("/cart");
    const res = await b.back(asha, () => {
      vi.stubEnv("OTP_PEPPER", "");
      resetEnvForTests();
    });
    expect([res.status, where(res)]).toEqual([303, "/login?google=failed"]);
    expect(b.jar.size).toBe(0);
  });

  it("shares the email code's per-IP budget", async () => {
    const key = "otp-verify:ip:203.0.113.20";
    const expiresAt = new Date(T.getTime() + 3_600_000);
    await (
      await col(RATE_LIMITS_COLLECTION)
    ).insertOne({ _id: key as never, count: 60, expiresAt });
    expect(where(await googleBrowser().signIn(asha))).toBe("/login?google=wait");
  });
});

describe("next", () => {
  it.each([
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/.//evil.example",
    "/\t/evil.example",
    "javascript:alert(1)",
    "/api/auth/logout",
    "/login?next=//evil.example",
  ])("%j goes home instead", async (next) => {
    await existing();
    expect(where(await googleBrowser().signIn(asha, next))).toBe("/");
  });

  it("keeps a page of ours with its query", async () => {
    await existing();
    expect(where(await googleBrowser().signIn(asha, "/checkout?step=rx"))).toBe(
      "/checkout?step=rx",
    );
  });
});

/** A customer whose Gmail address Google proves: the first Google sign-in ties and signs in. */
async function existing() {
  return (await findOrCreateUserByIdentifier({ channel: "email", value: "asha@gmail.com" }, T))
    .user;
}

describe("a new customer", () => {
  it("has no account, session or audit row: only the waiting record, by hash", async () => {
    const b = googleBrowser();
    expect(where(await b.signIn(asha, "/cart"))).toBe("/login?google=continue&next=%2Fcart");
    for (const name of [USERS_COLLECTION, SESSIONS_COLLECTION, "audit_logs"]) {
      expect(await (await col(name)).countDocuments(), name).toBe(0);
    }
    const token = b.jar.get("__Host-aarv_google_next")!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await (await col(GOOGLE_PENDING_COLLECTION)).findOne();
    expect(stored).toMatchObject({ sub: "g-asha", email: "asha@gmail.com", trusted: true });
    expect(JSON.stringify(stored)).not.toContain(token);
  });
});

describe("a returning customer", () => {
  it("gets a new session, and the one presented is ended", async () => {
    await existing();
    const b = googleBrowser();
    await b.signIn(asha);
    const old = b.jar.get("__Host-aarv_sid");
    expect(old).toBeDefined();
    expect(where(await b.signIn(asha, "/account"))).toBe("/account");
    expect(b.jar.get("__Host-aarv_sid")).not.toBe(old);
    expect(await (await col(SESSIONS_COLLECTION)).countDocuments()).toBe(1);
    const logins = await (await col("audit_logs")).find({ action: "auth.login" }).toArray();
    expect(logins.map((a) => a.meta)).toEqual([
      { channel: "google", isNewUser: false },
      { channel: "google", isNewUser: false },
    ]);
    const linked = await (
      await col("audit_logs")
    )
      .find({ action: "account.channel_add" })
      .toArray();
    expect(linked.map((a) => a.meta)).toEqual([{ channel: "google" }]);
  });

  it("is answered without caching, with a host-only customer session cookie", async () => {
    await existing();
    const res = await googleBrowser().signIn(asha);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.getSetCookie().join("\n")).toMatch(/__Host-aarv_sid=[^;]+; Path=\/;/);
  });
});

describe("/dev/google", () => {
  const open = (q: URLSearchParams) =>
    FAKE_PAGE(
      new Request(`${TEST_ORIGIN}/dev/google?${q}`, { headers: googleBrowser().headers() }),
    );

  it("goes back only to our own callback", async () => {
    const { auth } = await googleBrowser().start();
    const q = new URLSearchParams(auth!.searchParams);
    expect((await open(q)).headers.get("content-type")).toContain("text/html");
    q.set("choice", "cancel");
    expect(where(await open(q))).toContain(`${TEST_ORIGIN}/api/auth/google/callback?`);
    q.set("redirect_uri", "https://evil.example/api/auth/google/callback");
    expect((await open(q)).status).toBe(404);
  });
});
