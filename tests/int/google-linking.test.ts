import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  findOrCreateUserByIdentifier,
  setUserRole,
  setUserStatus,
  setVerifiedIdentifier,
  USERS_COLLECTION,
  type UserDoc,
} from "@/server/auth/users";
import { openLoginSession } from "@/server/auth/login";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { GOOGLE_PENDING_COLLECTION } from "@/server/auth/google-pending";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { withTransaction } from "@/server/db/transaction";
import { resetDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { readOutbox } from "@/server/providers/outbox";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { googleBrowser } from "../helpers/google";
import { TEST_ORIGIN } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";

/** The account-takeover rules: when a Google account may open an existing store account. */
const T = new Date("2026-12-19T04:30:00Z");
const gmail = { sub: "g-asha", email: "asha@gmail.com", email_verified: true, name: "Asha Rao" };
const outlook = { ...gmail, email: "asha@outlook.com" };

const env = () => {
  vi.stubEnv("OTP_PEPPER", "x".repeat(64));
  vi.stubEnv("GOOGLE_SIGN_IN_FAKE", "1");
  vi.stubEnv("APP_URL", TEST_ORIGIN);
  resetEnvForTests();
};
beforeAll(async () => {
  env();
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
  installClock(T.toISOString());
  await clearCollections(
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    GOOGLE_PENDING_COLLECTION,
    RATE_LIMITS_COLLECTION,
    "audit_logs",
    "dev_outbox",
  );
});

const users = async () => (await getDb()).collection<UserDoc>(USERS_COLLECTION);
const sessions = async () => (await getDb()).collection(SESSIONS_COLLECTION).countDocuments();
const byEmail = async (email: string) => (await users()).findOne({ email });
const account = async (email: string) =>
  (await findOrCreateUserByIdentifier({ channel: "email", value: email }, T)).user;
const where = (res: Response) => res.headers.get("location");
const waiting = async () => (await getDb()).collection(GOOGLE_PENDING_COLLECTION).find().toArray();

describe("linking Google to an existing account by email", () => {
  it.each([
    ["a gmail.com address", gmail],
    ["a googlemail.com address", { ...gmail, email: "asha@googlemail.com" }],
    [
      "a hosted domain matching hd",
      { ...gmail, email: "asha@clinic.example", hd: "clinic.example" },
    ],
  ])("links and signs in for %s", async (_n, person) => {
    const user = await account(person.email);
    const b = googleBrowser();
    expect(where(await b.signIn(person, "/account"))).toBe("/account");
    expect(b.signedIn()).toBe(true);
    const after = await byEmail(person.email);
    expect(after).toMatchObject({ _id: user._id, googleSub: "g-asha", googleLinkedAt: T });
    expect(await (await users()).countDocuments()).toBe(1);
    // The account's own email is told, with no personal data in it (security review M1).
    const told = await readOutbox(person.email);
    expect(told).toHaveLength(1);
    expect(told[0]?.payload).toMatchObject({
      subject: "Google sign-in was connected to your Aarvion account",
    });
    expect(JSON.stringify(told[0]?.payload)).not.toMatch(/Asha|g-asha/);
    // A later sign-in by sub ties nothing new, so it tells nobody.
    await googleBrowser().signIn(person);
    expect(await readOutbox(person.email)).toHaveLength(1);
  });

  it.each([
    ["an unverified gmail address", { ...gmail, email_verified: false }],
    ["email_verified as a string", { ...gmail, email_verified: "true" }],
    ["an unverified address Google does not run", { ...outlook, email_verified: false }],
  ])("keeps nothing to link or sign up with for %s", async (_n, person) => {
    await account(person.email);
    const b = googleBrowser();
    expect(where(await b.signIn(person, "/cart"))).toBe("/login?google=unverified&next=%2Fcart");
    expect(b.signedIn()).toBe(false);
    expect(await waiting()).toEqual([]);
    expect((await byEmail(person.email))?.googleSub).toBeUndefined();
  });

  it("opens no session when Google is untied between the read and the session", async () => {
    const user = await account(gmail.email);
    await googleBrowser().signIn(gmail);
    const tied = (await byEmail(gmail.email))!;
    await (await users()).updateOne({ _id: user._id }, { $unset: { googleSub: "" } });
    const before = await sessions();
    const opened = await openLoginSession({
      user: tied,
      isNewUser: false,
      channel: "google",
      googleSub: tied.googleSub,
      existingToken: null,
      now: T,
    });
    expect(opened).toEqual({ refused: "unlinked" });
    expect(await sessions()).toBe(before);
  });

  it.each([
    ["an address Google does not run", outlook],
    ["an hd of another domain", { ...gmail, email: "asha@clinic.example", hd: "evil.example" }],
    ["a parent domain in hd", { ...gmail, email: "asha@a.clinic.example", hd: "clinic.example" }],
    ["a gmail look-alike", { ...gmail, email: "asha@gmail.com.evil.example" }],
    ["gmail.com as a subdomain", { ...gmail, email: "asha@x.gmail.com" }],
  ])("opens nothing for %s: our own email code must prove it first", async (_n, person) => {
    await account(person.email);
    const b = googleBrowser();
    expect(where(await b.signIn(person, "/account"))).toBe(
      "/login?google=continue&next=%2Faccount",
    );
    expect(b.signedIn()).toBe(false);
    expect(await sessions()).toBe(0);
    expect(await waiting()).toMatchObject([{ email: person.email, trusted: false }]);
    expect((await byEmail(person.email))?.googleSub).toBeUndefined();
    expect(await (await getDb()).collection("audit_logs").countDocuments()).toBe(0);
  });

  it("answers the same for an unproved address with and without an account", async () => {
    await account(outlook.email);
    const known = googleBrowser();
    const unknown = googleBrowser();
    const a = await known.signIn(outlook);
    const b = await unknown.signIn({ ...outlook, sub: "g-2", email: "nobody@outlook.com" });
    expect([a.status, where(a)]).toEqual([b.status, where(b)]);
    const names = (r: Response) => r.headers.getSetCookie().map((c) => c.split("=")[0]);
    expect(names(a)).toEqual(names(b));
    expect((await waiting()).map((p) => p.trusted)).toEqual([false, false]);
  });
});

describe("an account that already has a Google account", () => {
  it("is never re-tied: a second Google account with its address is refused", async () => {
    await account(gmail.email);
    await googleBrowser().signIn(gmail);
    const before = await sessions();
    const b = googleBrowser();
    const res = await b.signIn({ ...gmail, sub: "g-other" });
    expect(where(res)).toBe("/login?google=other_account");
    expect(b.signedIn()).toBe(false);
    expect(await sessions()).toBe(before);
    expect((await byEmail(gmail.email))?.googleSub).toBe("g-asha");
  });

  it("is found by sub, whatever address Google now gives", async () => {
    const user = await account(gmail.email);
    await googleBrowser().signIn(gmail);
    const b = googleBrowser();
    expect(
      where(await b.signIn({ ...gmail, email: "new@outlook.com", email_verified: false })),
    ).toBe("/");
    expect(b.signedIn()).toBe(true);
    const all = await (await users()).find().toArray();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ _id: user._id, email: gmail.email });
  });

  it("loses the Google account when its email is replaced", async () => {
    const user = await account(gmail.email);
    await googleBrowser().signIn(gmail);
    await withTransaction((tx) =>
      setVerifiedIdentifier(user._id, { channel: "email", value: "new@example.com" }, T, tx),
    );
    const b = googleBrowser();
    expect(where(await b.signIn(gmail))).toBe("/login?google=continue");
    expect(b.signedIn()).toBe(false);
    expect((await byEmail("new@example.com"))?.googleSub).toBeUndefined();
  });
});

describe("races", () => {
  it("one Google account in two tabs after one store account: both are signed in", async () => {
    const user = await account(gmail.email);
    const tabs = [googleBrowser("203.0.113.1"), googleBrowser("203.0.113.2")];
    for (let run = 0; run < 5; run++) {
      await (await users()).updateOne({ _id: user._id }, { $unset: { googleSub: "" } });
      await Promise.all(tabs.map((t) => t.start()));
      const to = await Promise.all(tabs.map((t) => t.back(gmail)));
      expect(to.map(where)).toEqual(["/", "/"]);
    }
    expect((await byEmail(gmail.email))?.googleSub).toBe("g-asha");
  });

  it("two Google accounts after one store account: exactly one is tied", async () => {
    await account(gmail.email);
    const [a, b] = [googleBrowser("203.0.113.1"), googleBrowser("203.0.113.2")];
    await Promise.all([a.start(), b.start()]);
    const to = await Promise.all([a.back(gmail), b.back({ ...gmail, sub: "g-other" })]);
    expect(to.map(where).sort()).toEqual(["/", "/login?google=other_account"]);
    expect([a.signedIn(), b.signedIn()].filter(Boolean)).toHaveLength(1);
  });
});

describe("staff and suspended accounts", () => {
  it.each(["pharmacist", "operations", "admin"] as const)(
    "refuses a %s, linked or not, with no session and no link",
    async (role) => {
      const user = await account(gmail.email);
      await setUserRole(user._id, role, T);
      const b = googleBrowser();
      expect(where(await b.signIn(gmail, "/admin"))).toBe("/login?google=staff&next=%2Fadmin");
      expect((await byEmail(gmail.email))?.googleSub).toBeUndefined();
      await (await users()).updateOne({ _id: user._id }, { $set: { googleSub: "g-asha" } });
      expect(where(await b.signIn(gmail))).toBe("/login?google=staff");
      expect(b.signedIn()).toBe(false);
      expect(await sessions()).toBe(0);
    },
  );

  it("refuses a suspended account, linked or not", async () => {
    const user = await account(gmail.email);
    await setUserStatus(user._id, "suspended", T);
    const b = googleBrowser();
    expect(where(await b.signIn(gmail))).toBe("/login?google=suspended");
    expect((await byEmail(gmail.email))?.googleSub).toBeUndefined();
    await (await users()).updateOne({ _id: user._id }, { $set: { googleSub: "g-asha" } });
    expect(where(await b.signIn(gmail))).toBe("/login?google=suspended");
    expect(await sessions()).toBe(0);
  });
});
