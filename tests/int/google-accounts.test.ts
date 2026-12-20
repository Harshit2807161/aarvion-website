import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GOOGLE_PENDING_COLLECTION,
  peekPending,
  savePending,
  takePending,
} from "@/server/auth/google-pending";
import {
  findOrCreateUserByIdentifier,
  findUserByGoogleSub,
  linkGoogleSub,
  recordGoogleLogin,
  setUserRole,
  setUserStatus,
  setVerifiedIdentifier,
  unlinkGoogleSub,
  USERS_COLLECTION,
  type UserDoc,
} from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { withTransaction } from "@/server/db/transaction";
import { resetEnvForTests } from "@/server/env";
import { buildExport } from "@/server/privacy/export";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";

/** Where a Google account is kept: `users.googleSub`, and the waiting `google_signins` record. */
const T = new Date("2026-12-19T04:30:00Z");
const later = new Date(T.getTime() + 60_000);

beforeAll(async () => {
  vi.stubEnv("OTP_PEPPER", "x".repeat(64));
  resetEnvForTests();
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  await stopMemoryReplSet();
  vi.unstubAllEnvs();
  resetEnvForTests();
});
beforeEach(() => clearCollections(USERS_COLLECTION, GOOGLE_PENDING_COLLECTION));

const users = async () => (await getDb()).collection<UserDoc>(USERS_COLLECTION);
const account = async (email: string) =>
  (await findOrCreateUserByIdentifier({ channel: "email", value: email }, T)).user;
const reread = async (u: UserDoc) => (await users()).findOne({ _id: u._id });

describe("linkGoogleSub", () => {
  it("ties a Google account to an active customer who holds the address", async () => {
    const u = await account("asha@gmail.com");
    const linked = await linkGoogleSub(u._id, "asha@gmail.com", "g-1", later);
    expect(linked).toMatchObject({ googleSub: "g-1", googleLinkedAt: later, lastLoginAt: later });
    expect((await findUserByGoogleSub("g-1"))?._id).toEqual(u._id);
  });

  it("never re-ties an account that already has a Google account, even the same one", async () => {
    const u = await account("asha@gmail.com");
    await linkGoogleSub(u._id, "asha@gmail.com", "g-1", T);
    expect(await linkGoogleSub(u._id, "asha@gmail.com", "g-2", later)).toBeNull();
    expect(await linkGoogleSub(u._id, "asha@gmail.com", "g-1", later)).toBeNull();
    expect(await reread(u)).toMatchObject({ googleSub: "g-1", googleLinkedAt: T });
  });

  it("writes nothing when the address is no longer the user's", async () => {
    const u = await account("asha@gmail.com");
    expect(await linkGoogleSub(u._id, "other@gmail.com", "g-1", T)).toBeNull();
    expect((await reread(u))?.googleSub).toBeUndefined();
  });

  it.each(["pharmacist", "operations", "admin"] as const)("never ties a %s", async (role) => {
    const u = await account("asha@gmail.com");
    await setUserRole(u._id, role, T);
    expect(await linkGoogleSub(u._id, "asha@gmail.com", "g-1", T)).toBeNull();
    expect((await reread(u))?.googleSub).toBeUndefined();
  });

  it("never ties a suspended customer", async () => {
    const u = await account("asha@gmail.com");
    await setUserStatus(u._id, "suspended", T);
    expect(await linkGoogleSub(u._id, "asha@gmail.com", "g-1", T)).toBeNull();
  });

  it("refuses a Google account another user holds (googleSub_unique)", async () => {
    const [a, b] = [await account("a@gmail.com"), await account("b@gmail.com")];
    await linkGoogleSub(a._id, "a@gmail.com", "g-1", T);
    expect(await linkGoogleSub(b._id, "b@gmail.com", "g-1", T)).toBeNull();
    expect((await reread(b))?.googleSub).toBeUndefined();
  });

  it("lets exactly one of two racing Google accounts win", async () => {
    const u = await account("asha@gmail.com");
    const won = await Promise.all(
      ["g-1", "g-2", "g-3"].map((sub) => linkGoogleSub(u._id, "asha@gmail.com", sub, T)),
    );
    expect(won.filter(Boolean)).toHaveLength(1);
  });

  it("is index-backed and refuses a second holder at the database too", async () => {
    const [a, b] = [await account("a@gmail.com"), await account("b@gmail.com")];
    const col = await users();
    await col.updateOne({ _id: a._id }, { $set: { googleSub: "g-1" } });
    await expect(col.updateOne({ _id: b._id }, { $set: { googleSub: "g-1" } })).rejects.toThrow(
      /E11000/,
    );
    const plan = await col.find({ googleSub: { $eq: "g-1", $type: "string" } }).explain();
    expect(JSON.stringify(plan)).toContain("googleSub_unique");
  });
});

describe("recordGoogleLogin", () => {
  it("stamps the login only while the account is tied to that sub and an active customer", async () => {
    const u = await account("asha@gmail.com");
    expect(await recordGoogleLogin(u._id, "g-1", later)).toBeNull();
    await linkGoogleSub(u._id, "asha@gmail.com", "g-1", T);
    expect(await recordGoogleLogin(u._id, "g-1", later)).toMatchObject({ lastLoginAt: later });
    expect(await recordGoogleLogin(u._id, "g-2", later)).toBeNull();
    await setUserStatus(u._id, "suspended", T);
    expect(await recordGoogleLogin(u._id, "g-1", later)).toBeNull();
  });
});

describe("unlinkGoogleSub", () => {
  const unlink = (u: UserDoc) => withTransaction((tx) => unlinkGoogleSub(u._id, later, tx));

  it("unties Google from an account with a verified email", async () => {
    const u = await account("asha@gmail.com");
    await linkGoogleSub(u._id, "asha@gmail.com", "g-1", T);
    expect(await unlink(u)).toBe(true);
    const after = await reread(u);
    expect(after).not.toHaveProperty("googleSub");
    expect(after).not.toHaveProperty("googleLinkedAt");
    expect(await unlink(u)).toBe(false);
  });

  it("leaves Google in place when the account has no verified email", async () => {
    const u = await account("asha@gmail.com");
    await (
      await users()
    ).updateOne({ _id: u._id }, { $set: { googleSub: "g-1" }, $unset: { emailVerifiedAt: "" } });
    expect(await unlink(u)).toBe(false);
    expect((await reread(u))?.googleSub).toBe("g-1");
  });
});

describe("a new or replaced email", () => {
  it("creates a sign-up with its Google account on insert only", async () => {
    const consents = {
      channel: "google" as const,
      termsPrivacy: { version: "v", at: T },
      adult: { at: T },
      marketing: { optedIn: false, at: T },
    };
    const signup = { name: "Asha", consents, googleSub: "g-1" };
    const id = { channel: "email" as const, value: "asha@gmail.com" };
    const made = await findOrCreateUserByIdentifier(id, T, signup);
    expect(made).toMatchObject({ created: true, user: { googleSub: "g-1", googleLinkedAt: T } });
    const again = await findOrCreateUserByIdentifier(id, later, { ...signup, googleSub: "g-2" });
    expect(again).toMatchObject({ created: false, user: { googleSub: "g-1" } });
  });

  it("unties Google when the email is replaced, and not when a phone is", async () => {
    const u = await account("asha@gmail.com");
    await linkGoogleSub(u._id, "asha@gmail.com", "g-1", T);
    const phone = { channel: "phone" as const, value: "+919876543210" };
    await withTransaction((tx) => setVerifiedIdentifier(u._id, phone, later, tx));
    expect((await reread(u))?.googleSub).toBe("g-1");
    const email = { channel: "email" as const, value: "new@example.com" };
    await withTransaction((tx) => setVerifiedIdentifier(u._id, email, later, tx));
    expect(await reread(u)).not.toHaveProperty("googleSub");
  });
});

describe("the data export", () => {
  it("lists the Google account id and when it was connected, or null", async () => {
    const u = await account("asha@gmail.com");
    expect((await buildExport(u._id, T)).account.google).toBeNull();
    await linkGoogleSub(u._id, "asha@gmail.com", "g-1", T);
    expect((await buildExport(u._id, T)).account.google).toEqual({
      id: "g-1",
      connectedAt: T.toISOString(),
    });
  });
});

describe("google_signins", () => {
  const pending = { sub: "g-1", email: "asha@gmail.com", trusted: true, name: "Asha" };
  const col = async () => (await getDb()).collection(GOOGLE_PENDING_COLLECTION);

  it("stores only the token's hash, with a 10 minute expiry", async () => {
    const token = await savePending(pending, T);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await (await col()).findOne();
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(stored?.expiresAt).toEqual(new Date(T.getTime() + 600_000));
  });

  it("is peeked while live, taken once, and never after 10 minutes", async () => {
    const token = await savePending(pending, T);
    expect(await peekPending(token, T)).toMatchObject(pending);
    expect(await peekPending("x".repeat(43), T)).toBeNull();
    expect(await peekPending(token, new Date(T.getTime() + 600_000))).toBeNull();
    const taken = await Promise.all([takePending(token, T), takePending(token, T)]);
    expect(taken.filter(Boolean)).toHaveLength(1);
    expect(await peekPending(token, T)).toBeNull();
  });

  it("is taken for a given address only when it is that address", async () => {
    const token = await savePending(pending, T);
    expect(await takePending(token, T, "other@gmail.com")).toBeNull();
    expect(await takePending(token, T, "asha@gmail.com")).toMatchObject(pending);
  });
});
