import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE as DISCONNECT } from "@/app/api/account/google/route";
import { POLICY_VERSION } from "@/config/site";
import { GOOGLE_PENDING_COLLECTION } from "@/server/auth/google-pending";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION, type UserDoc } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { buildExport } from "@/server/privacy/export";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { DEFAULT_SIGNUP } from "../helpers/auth";
import { installClock } from "../helpers/clock";
import { googleBrowser } from "../helpers/google";
import { jsonReq, TEST_ORIGIN } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { signedIn } from "../helpers/session";

/** A new customer's sign-up step after Google, the waiting record, and disconnecting Google. */
const T = new Date("2026-12-19T04:30:00Z");
const asha = { sub: "g-asha", email: "Asha@Gmail.com", email_verified: true, name: "Asha Rao" };
const NEXT = "__Host-aarv_google_next";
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

async function signUp() {
  const b = googleBrowser();
  await b.signIn(asha, "/cart");
  const res = await b.finish({ signup: { ...DEFAULT_SIGNUP, name: "Asha R", marketing: true } });
  expect(res.status).toBe(200);
  return { b, body: (await res.json()) as { user: { id: string }; isNewUser: boolean } };
}

describe("the waiting sign-in", () => {
  it("shows this browser only its own address and name, and whether a code is needed", async () => {
    const b = googleBrowser();
    expect(await b.pending()).toEqual({ pending: null });
    await b.signIn(asha);
    expect(await b.pending()).toEqual({
      pending: { email: "asha@gmail.com", name: "Asha Rao", needsCode: false },
    });
    expect(await googleBrowser().pending()).toEqual({ pending: null });
    const res = await b.pendingResponse();
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("is gone after 10 minutes", async () => {
    const b = googleBrowser();
    await b.signIn(asha);
    clock.advance(600_000);
    expect(await b.pending()).toEqual({ pending: null });
  });
});

describe("a new customer", () => {
  it("gets an account with the usual consent record, a session and an audit row", async () => {
    const { b, body } = await signUp();
    expect(body.isNewUser).toBe(true);
    expect(b.signedIn()).toBe(true);
    expect(b.jar.has(NEXT)).toBe(false);
    const user = (await (await col(USERS_COLLECTION)).findOne()) as unknown as UserDoc;
    expect(user).toMatchObject({
      email: "asha@gmail.com",
      emailVerifiedAt: T,
      name: "Asha R",
      role: "customer",
      googleSub: "g-asha",
      consents: {
        channel: "google",
        termsPrivacy: { version: POLICY_VERSION, at: T },
        adult: { at: T },
        marketing: { optedIn: true, at: T },
      },
    });
    expect(user).not.toHaveProperty("picture");
    const audit = await (await col("audit_logs")).findOne({ action: "auth.login" });
    expect(audit?.meta).toEqual({ channel: "google", isNewUser: true });
    expect((await buildExport(user._id, T)).account.google).toEqual({
      id: "g-asha",
      connectedAt: T.toISOString(),
    });
    expect(await (await col(GOOGLE_PENDING_COLLECTION)).countDocuments()).toBe(0);
  });

  it.each([{ adult: false }, { termsPrivacy: false }, { name: "" }])(
    "cannot skip %j, and can try again",
    async (change) => {
      const b = googleBrowser();
      await b.signIn(asha);
      expect((await b.finish({ signup: { ...DEFAULT_SIGNUP, ...change } })).status).toBe(400);
      expect(await (await col(USERS_COLLECTION)).countDocuments()).toBe(0);
      expect((await b.finish({ signup: DEFAULT_SIGNUP })).status).toBe(200);
    },
  );

  it("finishes once, and only within 10 minutes", async () => {
    const b = googleBrowser();
    await b.signIn(asha);
    const token = b.jar.get(NEXT)!;
    clock.advance(600_000);
    const late = await b.finish({ signup: DEFAULT_SIGNUP });
    expect([late.status, await late.json()]).toEqual([400, { error: "expired" }]);
    await b.signIn(asha);
    const fresh = b.jar.get(NEXT)!;
    expect(fresh).not.toBe(token);
    expect((await b.finish({ signup: DEFAULT_SIGNUP })).status).toBe(200);
    b.jar.set(NEXT, fresh);
    expect((await b.finish({ signup: DEFAULT_SIGNUP })).status).toBe(400);
    expect(await (await col(USERS_COLLECTION)).countDocuments()).toBe(1);
  });

  it("needs this browser's own waiting record and our own origin", async () => {
    const b = googleBrowser();
    await b.signIn(asha);
    const other = googleBrowser();
    expect((await other.finish({ signup: DEFAULT_SIGNUP })).status).toBe(400);
    const cross = await b.finish({ signup: DEFAULT_SIGNUP }, { origin: "https://evil.example" });
    expect(cross.status).toBe(403);
    expect(await (await col(USERS_COLLECTION)).countDocuments()).toBe(0);
  });

  it("shares the email code's per-IP budget", async () => {
    const b = googleBrowser();
    await b.signIn(asha);
    const key = "otp-verify:ip:203.0.113.20";
    await (
      await col(RATE_LIMITS_COLLECTION)
    ).updateOne({ _id: key as never }, { $set: { count: 60 } });
    const res = await b.finish({ signup: DEFAULT_SIGNUP });
    expect([res.status, res.headers.has("retry-after")]).toEqual([429, true]);
  });

  it("answers 404 while Google sign-in is off", async () => {
    const b = googleBrowser();
    await b.signIn(asha);
    vi.stubEnv("GOOGLE_SIGN_IN_FAKE", "");
    resetEnvForTests();
    expect((await b.finish({ signup: DEFAULT_SIGNUP })).status).toBe(404);
    expect((await b.pendingResponse()).status).toBe(404);
  });
});

describe("races at sign-up", () => {
  it("one Google account finishing sign-up twice makes one account", async () => {
    const [a, b] = [googleBrowser("203.0.113.1"), googleBrowser("203.0.113.2")];
    await Promise.all([a.signIn(asha), b.signIn(asha)]);
    const res = await Promise.all([a, b].map((x) => x.finish({ signup: DEFAULT_SIGNUP })));
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    expect(await (await col(USERS_COLLECTION)).countDocuments()).toBe(1);
  });

  it("two Google accounts finishing sign-up for one address: the second is refused", async () => {
    const [a, b] = [googleBrowser("203.0.113.1"), googleBrowser("203.0.113.2")];
    await Promise.all([a.signIn(asha), b.signIn({ ...asha, sub: "g-other" })]);
    const res = await Promise.all([a, b].map((x) => x.finish({ signup: DEFAULT_SIGNUP })));
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await (await col(USERS_COLLECTION)).countDocuments()).toBe(1);
    expect((await (await col(USERS_COLLECTION)).findOne())?.googleSub).toMatch(/^g-/);
  });
});

describe("disconnect", () => {
  const disconnect = (cookie: string, origin?: string) =>
    DISCONNECT(
      jsonReq("DELETE", "/api/account/google", undefined, { cookie, ...(origin && { origin }) }),
    );

  it("unties Google, keeps this session, ends the others and audits it", async () => {
    const { b } = await signUp();
    await googleBrowser().signIn(asha);
    expect(await (await col(SESSIONS_COLLECTION)).countDocuments()).toBe(2);
    const res = await disconnect(b.headers().cookie!);
    expect([res.status, await res.json()]).toEqual([200, { google: null }]);
    const user = await (await col(USERS_COLLECTION)).findOne();
    expect(user).not.toHaveProperty("googleSub");
    expect(user).not.toHaveProperty("googleLinkedAt");
    expect(await (await col(SESSIONS_COLLECTION)).countDocuments()).toBe(1);
    const audit = await (await col("audit_logs")).findOne({ action: "account.channel_change" });
    expect(audit?.meta).toEqual({ channel: "google", connected: false });
    expect((await disconnect(b.headers().cookie!)).status).toBe(200); // already done
  });

  it("leaves the email code as the way in; Google ties again only by its own rules", async () => {
    const { b } = await signUp();
    await disconnect(b.headers().cookie!);
    const again = googleBrowser();
    await again.signIn(asha);
    expect(again.signedIn()).toBe(true);
    expect((await (await col(USERS_COLLECTION)).findOne())?.googleSub).toBe("g-asha");
  });

  it("refuses without a verified email, for staff, signed out and from another origin", async () => {
    const { user, cookie } = await signedIn();
    await (
      await col(USERS_COLLECTION)
    ).updateOne({ _id: user._id }, { $set: { googleSub: "g-1" } });
    const locked = await disconnect(cookie);
    expect([locked.status, await locked.json()]).toEqual([409, { error: "email_required" }]);
    const staff = await signedIn({ role: "admin" });
    expect((await disconnect(staff.cookie)).status).toBe(403);
    expect((await disconnect("")).status).toBe(401);
    expect((await disconnect(cookie, "https://evil.example")).status).toBe(403);
    expect((await (await col(USERS_COLLECTION)).findOne({ _id: user._id }))?.googleSub).toBe("g-1");
  });
});
