import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as ME } from "@/app/api/admin/me/route";
import { limitStaff, requireStaff } from "@/server/admin/guard";
import { STAFF_CAPS } from "@/server/admin/permissions";
import { getAuth } from "@/server/auth/guards";
import { SESSIONS_COLLECTION, createSession } from "@/server/auth/sessions";
import {
  USERS_COLLECTION,
  getUserById,
  setUserRole,
  setUserStatus,
  type UserDoc,
} from "@/server/auth/users";
import { appendAudit } from "@/server/audit";
import { getDb } from "@/server/db/client";
import { withTransaction } from "@/server/db/transaction";
import { resetDepsForTests } from "@/server/deps";
import "@/server/db/register-all.ts";
import { withErrors } from "@/server/http";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { getReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { signedIn } from "../helpers/session";
import { seedStaff } from "../helpers/staff";

const AUDIT = "audit_logs";
const MIN = 60_000;
let clock: ReturnType<typeof installClock>;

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
  await clearCollections(USERS_COLLECTION, SESSIONS_COLLECTION, RATE_LIMITS_COLLECTION, AUDIT);
});

const me = (cookie?: string) => ME(getReq("/api/admin/me", cookie ? { cookie } : {}));
const req = (cookie: string) => getReq("/api/admin/x", { cookie });
const auditRows = async () => (await getDb()).collection(AUDIT).countDocuments();
const sessionsOf = async (user: UserDoc) =>
  (await getDb()).collection(SESSIONS_COLLECTION).countDocuments({ userId: user._id });
const rawSet = async (user: UserDoc, set: Partial<UserDoc>) =>
  (await getDb()).collection<UserDoc>(USERS_COLLECTION).updateOne({ _id: user._id }, { $set: set });

describe("GET /api/admin/me", () => {
  it("answers a pharmacist with their capabilities, without orders.act", async () => {
    const { user, cookie } = await seedStaff("pharmacist");
    const res = await me(cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await res.json()).toEqual({
      id: user._id.toHexString(),
      displayName: user.staff!.displayName,
      role: "pharmacist",
      caps: ["dashboard.read", "rx.read", "rx.file", "rx.decide", "orders.read"],
      idleMs: 1_800_000,
    });
  });

  it("gives an admin every capability, without a registration number", async () => {
    const { cookie } = await seedStaff("admin");
    expect((await (await me(cookie)).json()).caps).toEqual([...STAFF_CAPS]);
  });

  it("leaves rx.decide out for a pharmacist without a registration number", async () => {
    const { cookie } = await seedStaff("pharmacist", { regNo: null });
    const caps = (await (await me(cookie)).json()).caps as string[];
    expect(caps).toEqual(["dashboard.read", "rx.read", "rx.file", "orders.read"]);
  });

  it("falls back to the user's name, then a fixed label, without a staff profile", async () => {
    const { user, cookie } = await seedStaff("operations");
    await (
      await getDb()
    )
      .collection<UserDoc>(USERS_COLLECTION)
      .updateOne({ _id: user._id }, { $unset: { staff: "" }, $set: { name: "Asha Rao" } });
    expect((await (await me(cookie)).json()).displayName).toBe("Asha Rao");
    await (
      await getDb()
    )
      .collection<UserDoc>(USERS_COLLECTION)
      .updateOne({ _id: user._id }, { $unset: { name: "" } });
    expect((await (await me(cookie)).json()).displayName).toBe("Staff member");
  });

  it("401 without a cookie, 403 for a customer", async () => {
    const none = await me();
    expect(none.status).toBe(401);
    expect(await none.json()).toMatchObject({ error: "unauthenticated" });
    const { cookie } = await signedIn();
    const res = await me(cookie);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "forbidden" });
  });
});

describe("requireStaff", () => {
  it("never lets a customer through, whatever the capability", async () => {
    const { cookie } = await signedIn();
    for (const cap of STAFF_CAPS) {
      await expect(requireStaff(req(cookie), cap)).rejects.toMatchObject({ status: 403 });
    }
  });

  it("checks the capability: operations get orders.act but not rx.read", async () => {
    const { user, cookie } = await seedStaff("operations");
    const staff = await requireStaff(req(cookie), "orders.act");
    expect(staff.role).toBe("operations");
    expect(staff.actor).toEqual({ type: "user", userId: user._id, role: "operations" });
    await expect(requireStaff(req(cookie), "rx.read")).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
    });
  });

  // D1 review carry: the guard reads the staff profile from the stored user, so rx.decide works.
  it("uses the stored staff profile: a pharmacist needs a registration number for rx.decide, an admin does not", async () => {
    const reg = await seedStaff("pharmacist", { regNo: "DMC-12345" });
    expect((await requireStaff(req(reg.cookie), "rx.decide")).role).toBe("pharmacist");
    const unreg = await seedStaff("pharmacist", { regNo: null });
    await expect(requireStaff(req(unreg.cookie), "rx.decide")).rejects.toMatchObject({
      status: 403,
    });
    expect((await requireStaff(req(unreg.cookie), "rx.read")).role).toBe("pharmacist");
    // A registration number added later counts on the next request (read fresh).
    await rawSet(unreg.user, { staff: { displayName: "A", pharmacistRegNo: "DMC-7" } });
    expect((await requireStaff(req(unreg.cookie), "rx.decide")).role).toBe("pharmacist");
    const admin = await seedStaff("admin");
    expect((await requireStaff(req(admin.cookie), "rx.decide")).role).toBe("admin");
  });
});

describe("Review Focus 5: no data for a stale, suspended or demoted staff session", () => {
  it("a pharmacist session idle for 31 minutes is 401", async () => {
    const { cookie } = await seedStaff("pharmacist");
    clock.advance(31 * MIN);
    expect((await me(cookie)).status).toBe(401);
    expect(await auditRows()).toBe(0);
  });

  it("a customer-kind session of a user promoted since is 403 until a fresh sign-in", async () => {
    const { user, cookie } = await signedIn();
    // Raw update: setUserRole would revoke the session and give 401, not the 403 under test.
    await rawSet(user, { role: "pharmacist" });
    expect((await me(cookie)).status).toBe(403);
    const fresh = await createSession({ _id: user._id, role: "pharmacist" }, clock.now());
    expect((await requireStaff(req(`__Host-aarv_sid=${fresh.token}`), "rx.read")).role).toBe(
      "pharmacist",
    );
    expect(await auditRows()).toBe(0);
  });

  it("a staff-kind session whose user was demoted to customer is 403 (role read fresh)", async () => {
    const { user, cookie } = await seedStaff("admin", { regNo: "DMC-1" });
    await rawSet(user, { role: "customer" });
    expect((await me(cookie)).status).toBe(403);
  });

  it("suspending with setUserStatus revokes every session: 401", async () => {
    const { user, cookie } = await seedStaff("pharmacist");
    await createSession(user, clock.now()); // a second device
    expect(await setUserStatus(user._id, "suspended", clock.now())).toBe(true);
    expect((await me(cookie)).status).toBe(401);
    expect(await sessionsOf(user)).toBe(0);
    expect((await getUserById(user._id))?.status).toBe("suspended");
    expect(await auditRows()).toBe(0);
  });

  it("a suspended user's surviving session is refused, deleted, and stays dead after reactivation", async () => {
    const { user, cookie } = await seedStaff("admin", { status: "suspended" });
    await createSession(user, clock.now()); // another device that also missed the revoke
    expect(await sessionsOf(user)).toBe(2);
    expect(await getAuth(req(cookie), clock.now())).toBeNull();
    // Every session of the suspended user is gone, not just the one presented.
    expect(await sessionsOf(user)).toBe(0);
    expect((await me(cookie)).status).toBe(401);
    // Reactivation does not revive it: a fresh sign-in is needed.
    expect(await setUserStatus(user._id, "active", clock.now())).toBe(true);
    expect((await me(cookie)).status).toBe(401);
  });

  it("a suspended user's session is not slid before it is refused", async () => {
    const { user, cookie } = await seedStaff("pharmacist");
    clock.advance(5 * MIN); // due for a touch
    await rawSet(user, { status: "suspended" });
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
      expect(await getAuth(req(cookie), clock.now())).toBeNull();
    } finally {
      spy.mockRestore();
    }
    expect(touches).toEqual([]);
  });

  it("a suspended customer is signed out too", async () => {
    const { user, cookie } = await signedIn();
    await rawSet(user, { status: "suspended" });
    expect(await getAuth(req(cookie), clock.now())).toBeNull();
  });

  it("a role changed with setUserRole is 401 on the old cookie", async () => {
    const { user, cookie } = await seedStaff("operations");
    expect(await setUserRole(user._id, "admin", clock.now())).toBe(true);
    expect((await me(cookie)).status).toBe(401);
    expect(await auditRows()).toBe(0);
  });

  it("setUserStatus and setUserRole answer false for an unknown user", async () => {
    const { user } = await seedStaff("operations");
    await (await getDb()).collection(USERS_COLLECTION).deleteOne({ _id: user._id });
    expect(await setUserStatus(user._id, "suspended", clock.now())).toBe(false);
    expect(await setUserRole(user._id, "admin", clock.now())).toBe(false);
  });
});

describe("setUserStatus and setUserRole inside a caller's transaction (R6)", () => {
  const audit = (user: UserDoc) => ({
    at: clock.now(),
    action: "staff.status" as const,
    actor: { type: "system" as const },
    target: { type: "user", id: user._id.toHexString() },
  });

  it("commits the user update with the audit row, and leaves the revoke to the caller", async () => {
    const { user, cookie } = await seedStaff("pharmacist");
    await withTransaction(async (session) => {
      expect(await setUserStatus(user._id, "suspended", clock.now(), { session })).toBe(true);
      await appendAudit(audit(user), { session });
    });
    expect((await getUserById(user._id))?.status).toBe("suspended");
    expect(await auditRows()).toBe(1);
    // Not revoked inside the transaction, but already refused by getAuth.
    expect(await sessionsOf(user)).toBe(1);
    expect((await me(cookie)).status).toBe(401);
  });

  it("rolls both back when the transaction aborts", async () => {
    const { user, cookie } = await seedStaff("operations");
    await expect(
      withTransaction(async (session) => {
        await setUserRole(user._id, "admin", clock.now(), { session });
        await appendAudit({ ...audit(user), action: "staff.role" }, { session });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect((await getUserById(user._id))?.role).toBe("operations");
    expect(await auditRows()).toBe(0);
    expect((await me(cookie)).status).toBe(200);
  });
});

describe("limitStaff", () => {
  it("allows 300 mutations an hour per staff user, then 429 with Retry-After", async () => {
    const { cookie } = await seedStaff("operations");
    const staff = await requireStaff(req(cookie), "orders.act");
    for (let n = 0; n < 300; n++) await limitStaff(staff, "mutate", clock.now());
    const route = withErrors(async () => {
      await limitStaff(staff, "mutate", clock.now());
      return new Response(null, { status: 204 });
    });
    const res = await route(req(cookie));
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: "rate_limited" });
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    // Another staff user has their own budget, and file reads have theirs.
    const other = await requireStaff(req((await seedStaff("operations")).cookie), "orders.act");
    await expect(limitStaff(other, "mutate", clock.now())).resolves.toBeUndefined();
    await expect(limitStaff(staff, "file", clock.now())).resolves.toBeUndefined();
    const keys = await (
      await getDb()
    )
      .collection<{ _id: string }>(RATE_LIMITS_COLLECTION)
      .distinct("_id");
    expect(keys).toContain(`admin:user:${staff.user._id.toHexString()}`);
    expect(keys).toContain(`rx-file:staff:${staff.user._id.toHexString()}`);
  });

  it("allows 600 file reads an hour", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const staff = await requireStaff(req(cookie), "rx.file");
    for (let n = 0; n < 600; n++) await limitStaff(staff, "file", clock.now());
    await expect(limitStaff(staff, "file", clock.now())).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
    });
  });
});
