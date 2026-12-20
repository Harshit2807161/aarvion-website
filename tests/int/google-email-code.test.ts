import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as SEND } from "@/app/api/auth/otp/send/route";
import { POST as VERIFY } from "@/app/api/auth/otp/verify/route";
import { GOOGLE_PENDING_COLLECTION } from "@/server/auth/google-pending";
import { OTP_COLLECTION } from "@/server/auth/otp";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import {
  findOrCreateUserByIdentifier,
  setUserRole,
  USERS_COLLECTION,
  type UserDoc,
} from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { readOutbox } from "@/server/providers/outbox";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { DEFAULT_SIGNUP } from "../helpers/auth";
import { installClock } from "../helpers/clock";
import { googleBrowser } from "../helpers/google";
import { TEST_ORIGIN } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { lastOtpCode } from "../helpers/otp";

/**
 * An address Google is not authoritative for: our own email code proves it, and only then is the
 * Google account tied (the account-takeover rule's second half).
 */
const T = new Date("2026-12-19T04:30:00Z");
const outlook = { sub: "g-asha", email: "asha@outlook.com", email_verified: true, name: "Asha" };
let clock: ReturnType<typeof installClock>;

beforeAll(async () => {
  vi.stubEnv("OTP_PEPPER", "x".repeat(64));
  vi.stubEnv("GOOGLE_SIGN_IN_FAKE", "1");
  vi.stubEnv("APP_URL", TEST_ORIGIN);
  vi.stubEnv("VERCEL_ENV", "");
  resetEnvForTests();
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
  resetDepsForTests();
  clock = installClock(T.toISOString());
  await clearCollections(
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    GOOGLE_PENDING_COLLECTION,
    OTP_COLLECTION,
    RATE_LIMITS_COLLECTION,
    "audit_logs",
    "dev_outbox",
  );
});

const users = async () => (await getDb()).collection<UserDoc>(USERS_COLLECTION);
const byEmail = async (email: string) => (await users()).findOne({ email });
const account = async (email: string) =>
  (await findOrCreateUserByIdentifier({ channel: "email", value: email }, T)).user;

type Browser = ReturnType<typeof googleBrowser>;
async function emailCode(b: Browser, identifier: string, extra: object = {}) {
  const post = (path: string, body: unknown) =>
    new Request(new URL(path, TEST_ORIGIN), {
      method: "POST",
      headers: { ...b.headers(), origin: TEST_ORIGIN, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const send = await SEND(post("/api/auth/otp/send", { channel: "email", identifier }));
  expect(send.status).toBe(200);
  const code = await lastOtpCode(identifier);
  const verify = { channel: "email", identifier, code, ...extra };
  return b.take(await VERIFY(post("/api/auth/otp/verify", verify)));
}

describe("an address Google does not prove", () => {
  it("cannot finish without our code; the code then ties Google to the account", async () => {
    await account(outlook.email);
    const b = googleBrowser();
    await b.signIn(outlook);
    expect((await b.pending()).pending).toMatchObject({ email: outlook.email, needsCode: true });

    const refused = await b.finish({ signup: DEFAULT_SIGNUP });
    expect([refused.status, await refused.json()]).toEqual([409, { error: "email_code_required" }]);
    expect((await byEmail(outlook.email))?.googleSub).toBeUndefined();

    const res = await emailCode(b, outlook.email, { google: true });
    expect(await res.json()).toMatchObject({ isNewUser: false, googleLinked: true });
    expect(b.signedIn()).toBe(true);
    expect(b.jar.has("__Host-aarv_google_next")).toBe(false);
    expect((await byEmail(outlook.email))?.googleSub).toBe("g-asha");
    expect(await (await getDb()).collection(GOOGLE_PENDING_COLLECTION).countDocuments()).toBe(0);
    // A phished code cannot tie it silently: the account's own email is told (review M1).
    const told = (await readOutbox(outlook.email)).map((m) => m.payload.subject);
    expect(told).toContain("Google sign-in was connected to your Aarvion account");

    // From now on Google alone opens it, found by sub.
    const next = googleBrowser();
    await next.signIn(outlook);
    expect(next.signedIn()).toBe(true);
  });

  it("creates a new account with Google attached once our code proves the address", async () => {
    const b = googleBrowser();
    await b.signIn(outlook);
    const res = await emailCode(b, outlook.email, { google: true, signup: DEFAULT_SIGNUP });
    expect(await res.json()).toMatchObject({ isNewUser: true, googleLinked: true });
    expect(await byEmail(outlook.email)).toMatchObject({
      googleSub: "g-asha",
      consents: { channel: "email" },
    });
  });

  it("attaches nothing when the code proves another address, or Google was not asked for", async () => {
    await account(outlook.email);
    await account("victim@outlook.com");
    const b = googleBrowser();
    await b.signIn(outlook);
    const other = await emailCode(b, "victim@outlook.com", { google: true });
    expect(await other.json()).toMatchObject({ googleLinked: false });
    expect((await byEmail("victim@outlook.com"))?.googleSub).toBeUndefined();
    const plain = await emailCode(b, outlook.email);
    expect(await plain.json()).not.toHaveProperty("googleLinked");
    expect((await byEmail(outlook.email))?.googleSub).toBeUndefined();
  });

  it("attaches nothing for a code without this browser's waiting record", async () => {
    await account(outlook.email);
    await googleBrowser().signIn(outlook); // someone else's browser
    const b = googleBrowser();
    const res = await emailCode(b, outlook.email, { google: true });
    expect(await res.json()).toMatchObject({ googleLinked: false });
    expect((await byEmail(outlook.email))?.googleSub).toBeUndefined();
  });

  it("attaches nothing once the waiting record has expired", async () => {
    await account(outlook.email);
    const b = googleBrowser();
    await b.signIn(outlook);
    clock.advance(600_000);
    const res = await emailCode(b, outlook.email, { google: true });
    expect(await res.json()).toMatchObject({ googleLinked: false });
    expect((await byEmail(outlook.email))?.googleSub).toBeUndefined();
  });

  it("never re-ties an account that already has another Google account", async () => {
    await account(outlook.email);
    const first = googleBrowser();
    await first.signIn(outlook);
    await emailCode(first, outlook.email, { google: true });
    clock.advance(60_000);
    const b = googleBrowser();
    await b.signIn({ ...outlook, sub: "g-other" });
    const res = await emailCode(b, outlook.email, { google: true });
    expect(await res.json()).toMatchObject({ googleLinked: false });
    expect(b.signedIn()).toBe(true); // the code itself still signs in
    expect((await byEmail(outlook.email))?.googleSub).toBe("g-asha");
  });

  it("never ties Google to a staff account that signs in with the email code", async () => {
    const user = await account(outlook.email);
    await setUserRole(user._id, "admin", T);
    const b = googleBrowser();
    await b.signIn(outlook);
    const res = await emailCode(b, outlook.email, { google: true });
    expect(await res.json()).toMatchObject({ googleLinked: false });
    expect((await byEmail(outlook.email))?.googleSub).toBeUndefined();
  });
});
