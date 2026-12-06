import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as ME } from "@/app/api/auth/me/route";
import { getAuth } from "@/server/auth/guards";
import { SESSIONS_COLLECTION, createSession } from "@/server/auth/sessions";
import {
  USERS_COLLECTION,
  getUserById,
  setUserRole,
  setUserStatus,
  type UserDoc,
} from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { withTransaction } from "@/server/db/transaction";
import { resetDepsForTests } from "@/server/deps";
import "@/server/db/register-all.ts";
import { installClock } from "../helpers/clock";
import { getReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";

const MIN = 60_000;
let clock: ReturnType<typeof installClock>;
let n = 0;

beforeAll(async () => {
  await startMemoryReplSet();
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  resetDepsForTests();
  clock = installClock("2026-12-01T04:30:00Z");
  await clearCollections(USERS_COLLECTION, SESSIONS_COLLECTION);
});

async function insertUser(role: UserDoc["role"], status?: UserDoc["status"]): Promise<UserDoc> {
  const user: UserDoc = {
    _id: new ObjectId(),
    phone: `+9198000${String(10_000 + n++)}`,
    role,
    ...(status ? { status } : {}),
    createdAt: clock.now(),
    updatedAt: clock.now(),
    lastLoginAt: clock.now(),
  };
  await (await getDb()).collection<UserDoc>(USERS_COLLECTION).insertOne(user);
  return user;
}
const cookieOf = (token: string) => `__Host-aarv_sid=${token}`;
const req = (token: string) => getReq("/x", { cookie: cookieOf(token) });
const me = (token: string) => ME(getReq("/api/auth/me", { cookie: cookieOf(token) }));
const sessionsOf = async (user: UserDoc) =>
  (await getDb()).collection(SESSIONS_COLLECTION).countDocuments({ userId: user._id });
const setStatusRaw = async (user: UserDoc, status: "active" | "suspended") =>
  (await getDb())
    .collection<UserDoc>(USERS_COLLECTION)
    .updateOne({ _id: user._id }, { $set: { status } });

describe("getAuth and a suspended user", () => {
  it("refuses a surviving session, deletes all of the user's sessions, and reactivation does not revive them", async () => {
    const user = await insertUser("pharmacist", "suspended");
    const a = await createSession(user, clock.now());
    await createSession(user, clock.now()); // another device that also missed the revoke
    expect(await sessionsOf(user)).toBe(2);
    expect(await getAuth(req(a.token), clock.now())).toBeNull();
    expect(await sessionsOf(user)).toBe(0);
    expect(await setUserStatus(user._id, "active", clock.now())).toBe(true);
    expect(await getAuth(req(a.token), clock.now())).toBeNull();
  });

  it("signs a suspended customer out too", async () => {
    const user = await insertUser("customer");
    const { token } = await createSession(user, clock.now());
    await setStatusRaw(user, "suspended");
    expect((await me(token)).status).toBe(401);
    expect(await sessionsOf(user)).toBe(0);
  });

  it("never slides a suspended user's session before refusing it", async () => {
    const user = await insertUser("customer");
    const { token } = await createSession(user, clock.now());
    clock.advance(5 * MIN); // due for a touch
    await setStatusRaw(user, "suspended");
    const { Collection } = await import("mongodb");
    const touches: unknown[] = [];
    const real = Collection.prototype.updateOne;
    const spy = vi.spyOn(Collection.prototype, "updateOne").mockImplementation(function (
      this: InstanceType<typeof Collection>,
      ...args: Parameters<typeof real>
    ) {
      if (this.collectionName === SESSIONS_COLLECTION) touches.push(args[0]);
      return real.apply(this, args);
    } as typeof real);
    try {
      expect(await getAuth(req(token), clock.now())).toBeNull();
    } finally {
      spy.mockRestore();
    }
    expect(touches).toEqual([]);
  });

  it("an active status (or none) signs in and slides as before", async () => {
    const user = await insertUser("customer", "active");
    const { token } = await createSession(user, clock.now());
    clock.advance(5 * MIN);
    const auth = await getAuth(req(token), clock.now());
    expect(auth?.user._id).toEqual(user._id);
    expect(auth?.refreshed).toBe(true);
  });
});

describe("setUserStatus", () => {
  it("a suspension revokes every session and stores the status", async () => {
    const user = await insertUser("operations");
    const { token } = await createSession(user, clock.now());
    await createSession(user, clock.now());
    expect(await setUserStatus(user._id, "suspended", clock.now())).toBe(true);
    expect(await sessionsOf(user)).toBe(0);
    expect(await getAuth(req(token), clock.now())).toBeNull();
    expect(await getUserById(user._id)).toMatchObject({
      status: "suspended",
      updatedAt: clock.now(),
    });
  });

  it("reactivating revokes nothing", async () => {
    const user = await insertUser("customer");
    await createSession(user, clock.now());
    expect(await setUserStatus(user._id, "active", clock.now())).toBe(true);
    expect(await sessionsOf(user)).toBe(1);
  });

  it("answers false for an unknown user", async () => {
    expect(await setUserStatus(new ObjectId(), "suspended", clock.now())).toBe(false);
    expect(await setUserRole(new ObjectId(), "admin", clock.now())).toBe(false);
  });
});

describe("setUserStatus and setUserRole inside a caller's transaction (R6)", () => {
  it("commit with the transaction and leave the revoke to the caller", async () => {
    const user = await insertUser("pharmacist");
    const { token } = await createSession(user, clock.now());
    await withTransaction(async (session) => {
      expect(await setUserStatus(user._id, "suspended", clock.now(), { session })).toBe(true);
      expect(await setUserRole(user._id, "operations", clock.now(), { session })).toBe(true);
    });
    expect(await getUserById(user._id)).toMatchObject({
      status: "suspended",
      role: "operations",
    });
    expect(await sessionsOf(user)).toBe(1);
    // A session the caller failed to revoke is still refused, and then deleted.
    expect(await getAuth(req(token), clock.now())).toBeNull();
    expect(await sessionsOf(user)).toBe(0);
  });

  it("roll back with the transaction", async () => {
    const user = await insertUser("operations");
    await expect(
      withTransaction(async (session) => {
        await setUserStatus(user._id, "suspended", clock.now(), { session });
        await setUserRole(user._id, "admin", clock.now(), { session });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const after = await getUserById(user._id);
    expect(after?.role).toBe("operations");
    expect(after?.status).toBeUndefined();
  });
});
